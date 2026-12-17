// Serialized into the isolated publisher as well as used by the handoff.
export function sampleType(path) {
  const match = /^assets\/samples\/(display|example-uploads|responsive\/display|responsive\/example-uploads)\/(linen-doll|ceramic-mug|leather-handbag)(.*)$/.exec(path);
  if (!match) return null;
  const [, group, product, tail] = match;
  if (group === "example-uploads") return tail === ".jpg" ? "image/jpeg" : null;
  if (group === "responsive/example-uploads") return /^\/(120|240|480|960)\.webp$/.test(tail) ? "image/webp" : null;
  if (group === "display" && product === "linen-doll" &&
      /^\/front-(384|640|750|828|1080|1254)\.avif$/.test(tail)) return "image/avif";
  const view = /^\/((?:front(?:-left)?|back-(?:left|right))-three-quarter|(?:left|right)-profile|front|back)(.*)$/.exec(tail);
  return view && (group === "display" ? view[2] === ".webp" : /^\/(480|768|1254)\.webp$/.test(view[2]))
    ? "image/webp" : null;
}
