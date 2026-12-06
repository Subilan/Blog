import fs from 'node:fs/promises';
import { OSS_ORIGIN, normalizeOssKey, type ImageSize, type ImageSizeMap } from './oss-assets';

/**
 * 通过 OSS 的图片处理接口拿到图片宽高，构建时写进 HTML 的 width/height，
 * 让浏览器在图片下载完成前就能按正确比例占位。
 *
 * 结果缓存在 data/image-sizes.json 里：同一张图只查询一次，CI 上也能离线构建
 * （取不到尺寸时退化为原来的行为，不阻塞构建）。
 */
export const IMAGE_SIZES_PATH = 'data/image-sizes.json';

const FETCH_CONCURRENCY = 8;
const FETCH_TIMEOUT = 10_000;

let cached: ImageSizeMap | null = null;
let dirty = false;
const failed = new Set<string>();

// OSS 的 image/info 不支持 SVG，而且这类图基本是行内 emoji，尺寸由作者样式控制
const IMAGE_KEY_RE = /\.(?:jpe?g|png|webp|gif|avif)$/i;

/** 从 Markdown 源码里收集 oss:// 和直链形式的图片 key */
export function collectOssImageKeys(source: string) {
	const keys = new Set<string>();
	const add = (key: string) => {
		if (IMAGE_KEY_RE.test(key)) keys.add(normalizeOssKey(key));
	};
	for (const match of source.matchAll(/oss:\/\/([^)"'\s<>]+)/g)) add(match[1]);
	for (const match of source.matchAll(/https?:\/\/fnmdp\.oss-cn-beijing\.aliyuncs\.com\/public\/blog\/([^)"'\s<>]+)/g)) {
		add(match[1]);
	}
	return [...keys];
}

function toSizeMap(value: unknown): ImageSizeMap {
	const map: ImageSizeMap = {};
	if (!value || typeof value !== 'object') return map;
	for (const [key, entry] of Object.entries(value)) {
		if (!entry || typeof entry !== 'object') continue;
		const { width, height } = entry as Record<string, unknown>;
		if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
			map[key] = { width, height };
		}
	}
	return map;
}

async function loadSizes(): Promise<ImageSizeMap> {
	if (cached) return cached;
	try {
		cached = toSizeMap(JSON.parse(await fs.readFile(IMAGE_SIZES_PATH, 'utf8')));
	} catch {
		cached = {};
	}
	return cached;
}

function readInfoValue(info: unknown, field: string): string | undefined {
	if (!info || typeof info !== 'object' || !(field in info)) return undefined;
	const entry = (info as Record<string, unknown>)[field];
	if (!entry || typeof entry !== 'object' || !('value' in entry)) return undefined;
	const value = (entry as Record<string, unknown>).value;
	return typeof value === 'string' ? value : undefined;
}

async function fetchSize(key: string): Promise<ImageSize | null> {
	const url = `${OSS_ORIGIN}${normalizeOssKey(key).split('/').map(encodeURIComponent).join('/')}?x-oss-process=image/info`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
		if (!response.ok) return null;
		const info: unknown = await response.json();
		const width = Number(readInfoValue(info, 'ImageWidth'));
		const height = Number(readInfoValue(info, 'ImageHeight'));
		return width > 0 && height > 0 ? { width, height } : null;
	} catch {
		return null;
	}
}

/** 返回给定 key 中已知的尺寸；未知的会顺带查询并记入缓存 */
export async function imageSizesFor(keys: string[]): Promise<ImageSizeMap> {
	const sizes = await loadSizes();
	const missing = keys.filter(key => !sizes[key] && !failed.has(key));

	let cursor = 0;
	await Promise.all(
		Array.from({ length: Math.min(FETCH_CONCURRENCY, missing.length) }, async () => {
			while (cursor < missing.length) {
				const key = missing[cursor++]!;
				const size = await fetchSize(key);
				if (!size) {
					failed.add(key);
					continue;
				}
				sizes[key] = size;
				dirty = true;
			}
		})
	);

	const newlyFailed = missing.filter(key => failed.has(key));
	if (newlyFailed.length) {
		console.warn(`[image] ${newlyFailed.length} 张图取不到尺寸，跳过占位：${newlyFailed.slice(0, 5).join('、')}`);
	}

	return Object.fromEntries(keys.flatMap(key => (sizes[key] ? [[key, sizes[key]]] : [])));
}

/** 把本次查询到的尺寸写回缓存（按 key 排序，避免无意义的 diff） */
export async function flushImageSizes() {
	if (!dirty || !cached) return;
	const sorted = Object.fromEntries(Object.entries(cached).sort(([a], [b]) => a.localeCompare(b)));
	await fs.writeFile(IMAGE_SIZES_PATH, `${JSON.stringify(sorted, null, '\t')}\n`);
	dirty = false;
}
