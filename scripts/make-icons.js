import { mkdir, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, crc]);
}
await mkdir(new URL("../icons/", import.meta.url), { recursive: true });
for (const size of [192, 512]) {
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - size / 2) / size, dy = (y - size / 2) / size;
      const ball = dx * dx + dy * dy < .29 ** 2;
      const seam = ball && Math.abs(Math.abs(dx) - (.19 - .7 * dy * dy)) < .012;
      const color = seam ? [255, 255, 255] : ball ? [207, 230, 65] : [11, 143, 60];
      const offset = y * (size * 3 + 1) + 1 + x * 3;
      color.forEach((value, i) => { rows[offset + i] = value; });
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))
  ]);
  await writeFile(new URL(`../icons/icon-${size}.png`, import.meta.url), png);
}
