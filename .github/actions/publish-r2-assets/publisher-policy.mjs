// Functions below are emitted into a standalone module. Preserve their dependencies.
import {assetLimit, demoImageType, nextType, protectedNextType, embeddingType, isRecording} from "./assets.mjs";
import {sampleType} from "./reshoot.mjs";
import {bundleType} from "./unfinished/policy.mjs";

export function viteType(key) {
  const match = /^site-assets\/vite\/[a-f0-9]{64}\/assets\/[\w.-]+-[\w-]{8,64}\.(js|css|svg|woff2)$/.exec(key);
  return match && ({js:"text/javascript", css:"text/css", svg:"image/svg+xml", woff2:"font/woff2"})[match[1]];
}

function expectedHash(key, contentType) {
  const match = /^site-assets\/([a-f0-9]{64})\/(?:file\.(js|css|woff2|webp|avif|jpg|mp4|pdf|txt)|publication\.json)$/.exec(key);
  if (!match) return null;
  const type = {js:"text/javascript", css:"text/css", woff2:"font/woff2",
    webp:"image/webp", avif:"image/avif", jpg:"image/jpeg", mp4:"video/mp4",
    pdf:"application/pdf", txt:"text/plain", json:"application/json"}[match[2] || "json"];
  return type === contentType ? match[1] : null;
}

const files = {
  turbotoot: `const types = new Map([
    ["publication.json","application/json"], ["game.js","text/javascript"], ["game.css","text/css"],
    ["nunito.woff2","font/woff2"], ["lilita-one.woff2","font/woff2"],
    ["race.mp3","audio/mpeg"], ["farts.wav","audio/wav"],
  ]);
  return types.get(match[2]) === contentType ? match[1] : null;`,
  dontflinch: `const types = new Map([
    ["publication.json","application/json"], ["favicon.ico","image/x-icon"],
    ["tarantula.webp","image/webp"], ["logo.png","image/png"], ["icon-1024.png","image/png"],
    ["apple-touch-icon.png","image/png"], ["og-image-1200x630.png","image/png"],
  ]);
  return types.get(match[2]) === contentType ? match[1] : null;`,
};

function hashPolicy(type, fallback) {
  return `function expectedHash(key, contentType, sha256) {
  const type = ${type}(key);
  if (type) return contentType === type && typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256) ? sha256 : null;
  ${fallback}
}`;
}

const matchPath = `const match = validPath("/" + key);
  if (!match) return null;`;

function restricted(sample) {
  return `${matchPath}
  const expected = match[2] === "publication.json" ? "application/json" : ${sample ? "sampleType(match[2])" : "null"};
  return expected && expected === contentType ? match[1] : null;`;
}

export function policy(name, family, allowNext) {
  const result = {
    limits:"const limit = 16 * 1024 * 1024;", itemLimit:"limit", sizeLimit:"limit",
    audio:"", video:"", cvVideo:"", pdf:"", alternate:"", names:"",
  };
  if (name === "sitefactory") {
    return {...result, types:expectedHash.toString(), limits:"const limit = 32 * 1024 * 1024;",
      video:"video\\/mp4|", pdf:"pdf|", itemLimit:'(item.contentType === "video/mp4" ? limit : limit / 2)',
      sizeLimit:'(contentType === "video/mp4" ? limit : limit / 2)'};
  }
  let type = "viteType", definitions = "export " + viteType.toString();
  let fallback = 'return validPath("/" + key)?.[1];';
  if (family === "protected") {
    type = "publicType";
    const sample = name === "reshoot";
    const expression = allowNext ? `nextType(key) || protectedNextType(key,"tsilva/${name}")` :
      `bundleType("tsilva/${name}",key)`;
    definitions = [allowNext ? nextType + "\n" + protectedNextType : bundleType,
      sample ? sampleType : "", `function publicType(key) { return ${expression}; }`].join("\n");
    fallback = restricted(sample);
  } else if (family === "next") {
    result.pdf = "pdf|";
    if (name === "reshoot") {
      return {...result, types:`export ${sampleType}
function expectedHash(key, contentType) {
  ${restricted(true)}
}`};
    }
    type = "nextType";
    // Reuse the checked Next path rules, with a different default for Llame.
    const body = nextType.toString().slice(nextType.toString().indexOf("{") + 1);
    const demo = name === "demosim";
    definitions = (demo ? demoImageType + "\n" : "") +
      `export function nextType(key, llame = ${name === "llame"}) {` +
      (demo ? "\n  const image = demoImageType(key);\n  if (image) return image;" : "") + body;
    if (name === "curriculum-vitae") result.cvVideo = "video\\/mp4|";
    if (name === "llame") {
      result.limits = [isRecording,assetLimit].join("\n");
      result.itemLimit = 'assetLimit("tsilva/llame", item.key, item.contentType)';
      result.sizeLimit = 'assetLimit("tsilva/llame", key, contentType)';
    }
  } else if (Object.hasOwn(files, name)) {
    definitions = "function viteType() { return null; }";
    fallback = matchPath + "\n  " + files[name];
    if (name === "turbotoot") result.audio = "audio\\/(?:mpeg|wav)|";
  } else if (name === "embeddingviz") {
    type = "embeddingType";
    result.limits = [isRecording,embeddingType,assetLimit].join("\n");
    result.itemLimit = 'assetLimit("tsilva/embeddingviz",item.key,item.contentType)';
    result.sizeLimit = 'assetLimit("tsilva/embeddingviz",key,contentType)';
  }
  result.alternate = " || " + type + "(key)";
  result.types = definitions + "\n" + hashPolicy(type, fallback);
  return result;
}
