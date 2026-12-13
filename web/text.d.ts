// Text imports (`with { type: "text" }`), inlined by Bun's bundler.
declare module "*.md" {
  const text: string;
  export default text;
}
