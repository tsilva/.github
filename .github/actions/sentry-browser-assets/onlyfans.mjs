// Embedded into the browser entry. Discard arbitrary exceptions and request
// data. Only a fixed error label and public code locations leave the game.
export function gameError(event) {
  const values = event.exception?.values;
  if (!Array.isArray(values)) return null;
  const frames = values.flatMap(item => item.stacktrace?.frames ?? []).filter(frame =>
    typeof frame.filename === "string" &&
    /^https:\/\/assets-onlyfans\.tsilva\.eu\/site-assets\/bundle\/[a-f0-9]{64}\/(?:play\.js|(?:allocation|fans|layout|motion|resolution|speech|world)\.mjs)$/.test(frame.filename) &&
    Number.isSafeInteger(frame.lineno) && Number.isSafeInteger(frame.colno)
  ).map(({filename, lineno, colno}) => ({filename, lineno, colno}));
  if (!frames.length) return null;
  const images = (event.debug_meta?.images ?? []).filter(image =>
    frames.some(frame => frame.filename === image.code_file) && /^[a-f0-9-]{36}$/.test(image.debug_id)
  ).map(({code_file,debug_id}) => ({type:"sourcemap", code_file, debug_id}));
  return {
    event_id:event.event_id, timestamp:event.timestamp, release:event.release, platform:"javascript",
    environment:"production", level:"error", debug_meta:{images},
    exception:{values:[{type:"Error",value:"Game interface error",stacktrace:{frames}}]},
  };
}
