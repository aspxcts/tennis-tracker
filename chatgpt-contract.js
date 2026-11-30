// Words for ChatGPT. The app offers these with one tap so the coach never has to remember them.

export const INSTRUCTIONS = `I'm giving you my tennis app: one complete HTML file. Make the change I ask for, then give me back the COMPLETE updated file as a downloadable .html file (never a partial file, a diff, or only the changed code).

The app now has a cloud backup, so these rules matter:
1. Keep every line or block marked "TT-CLOUD" exactly as it is (for example "// TT-CLOUD:save", "<!-- TT-CLOUD:head -->", or the block between "TT-CLOUD:connect begin" and "TT-CLOUD:connect end"). Don't delete, rename, reorder or "clean up" them. If a change seems to need one of them changed, tell me instead of changing it.
2. Keep the <meta name="tt-build" ...> line at the top of <head> exactly as it is.
3. Keep the <link> tags in <head> for the manifest, icon and cloud.css. Don't add your own service worker or change how "./cloud.js" is loaded.
4. Saved data: every list of records (players, matches, drills and so on) must keep a unique text "id" on each item. Don't rename or remove saved fields (adding new ones is fine). Never put photos, videos, audio or other files inside the saved data as "data:" or "blob:" values; those stay on the device only. If a change would alter the structure of the saved data, tell me first.
5. Keep the "Export complete backup" button in Settings > Data. The Cloud & backup button is added next to it automatically.
6. Change only what I asked for. When you're done, say in a few plain sentences what you changed.`;

export function fixRequest(problems) {
  const list = problems.map(problem => `- ${problem}`).join("\n");
  return `My app update did not pass its automatic checks, so it was NOT published. Please fix the file and give me the COMPLETE updated file again. Keep every "TT-CLOUD" line and the tt-build line exactly as they are in the file I gave you.

What the checks found:
${list}`;
}
