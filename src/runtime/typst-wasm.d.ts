declare module '*bubblefish_typst_renderer' {
  export default function init(options: { module_or_path: BufferSource }): Promise<unknown>;
  export class TypstRenderer {
    render(request: Uint8Array): Uint8Array<ArrayBuffer>;
  }
}
