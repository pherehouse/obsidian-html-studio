declare module 'electron' { export const shell: { openPath(path: string): Promise<string> }; }
declare module 'single-filez-core/processors/compression/compression-extract.js' {
 export function extract(blob: Blob, options: { noBlobURL: boolean }): Promise<{ docContent: string }>;
}
declare module 'mhtml-to-html' { export function convert(data: Uint8Array): Promise<{ data: string }>; }
