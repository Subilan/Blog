import { visit } from 'unist-util-visit';
import type { Plugin } from 'unified';
import type { Root } from 'hast';

export const OSS_SCHEME = 'oss://';
export const OSS_BUCKET = 'fnmdp';
export const OSS_KEY_PREFIX = 'public/blog/';
export const OSS_ORIGIN = `https://${OSS_BUCKET}.oss-cn-beijing.aliyuncs.com/${OSS_KEY_PREFIX}`;
export const OSS_URI = `oss://${OSS_BUCKET}/${OSS_KEY_PREFIX}`;

export type ImageSize = { width: number; height: number };
export type ImageSizeMap = Record<string, ImageSize>;

export type OssAssetsOptions = {
	/** 图片文件在 OSS 上的尺寸，用来提前占位，避免加载时撑开页面 */
	sizes?: ImageSizeMap;
};

function ossKey(src: string) {
	if (src.startsWith(OSS_SCHEME)) return src.slice(OSS_SCHEME.length);
	if (src.startsWith(OSS_ORIGIN)) return src.slice(OSS_ORIGIN.length);
	return null;
}

const decodeSegment = (segment: string) => {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
};

/**
 * 统一 key 的写法：markdown 里的中文会被 mdast 转成百分号编码，
 * 而缓存、查询一律用解码后的形式，否则两边对不上。
 */
export function normalizeOssKey(key: string) {
	return key.split('/').map(decodeSegment).join('/');
}

export const rehypeOssAssets: Plugin<[OssAssetsOptions?], Root> = (options = {}) => {
	const sizes = options.sizes ?? {};
	return tree => {
		visit(tree, 'element', (node: any) => {
			const original = node.properties?.src;
			for (const property of ['src', 'href']) {
				const value = node.properties?.[property];
				if (typeof value !== 'string' || !value.startsWith(OSS_SCHEME)) continue;
				node.properties[property] = OSS_ORIGIN + value.slice(OSS_SCHEME.length);
			}

			if (node.tagName !== 'img' || typeof original !== 'string') return;
			// 手动指定了样式的图片（如行内 emoji、徽章）尺寸由作者控制，不参与骨架
			if (node.properties.style) return;

			node.properties.loading ??= 'lazy';
			node.properties.decoding ??= 'async';

			const key = ossKey(original);
			if (!key) return;

			const size = sizes[normalizeOssKey(key)];
			if (!size) return;
			node.properties.width = size.width;
			node.properties.height = size.height;
			node.properties['data-skeleton'] = 'true';
		});
	};
};
