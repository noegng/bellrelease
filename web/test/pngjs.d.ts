declare module 'pngjs' {
  export const PNG: {
    sync: { read(input: Buffer): { data: Buffer; width: number; height: number } };
  };
}
