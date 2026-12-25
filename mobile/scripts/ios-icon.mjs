// The app's icon as App Store Connect takes it, and as an iPhone shows it well:
// no alpha channel, and the background's colour right to every edge, where iOS
// rounds the corners itself.
//
//   node scripts/ios-icon.mjs opaque FROM_FOLDER TO_FOLDER
//   node scripts/ios-icon.mjs check FOLDER
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SVG = new URL("../icons/icon.svg", import.meta.url);
const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const CHANNELS = { 2: 3, 6: 4 };

const die = (why) => {
  console.error(`ios-icon.mjs: ${why}`);
  process.exit(1);
};

const paeth = (a, b, c) => {
  const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** The pixels of a PNG of eight bits a channel, with or without alpha. */
const read = (file) => {
  const png = readFileSync(file);
  if (!png.subarray(0, 8).equals(SIGNATURE)) die(`${file} is no PNG`);
  const data = [];
  let head;
  for (let at = 8; at < png.length; ) {
    const size = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + size);
    if (type === "IHDR") head = body;
    if (type === "IDAT") data.push(body);
    at += size + 12;
  }
  const [width, height] = [head.readUInt32BE(0), head.readUInt32BE(4)];
  const channels = CHANNELS[head[9]];
  if (head[8] !== 8 || !channels || head[12] !== 0) die(`${file} is a kind of PNG this can't read`);
  const raw = inflateSync(Buffer.concat(data));
  const row = width * channels;
  const pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const i = y * row + x;
      const a = x >= channels ? pixels[i - channels] : 0;
      const b = y > 0 ? pixels[i - row] : 0;
      const c = x >= channels && y > 0 ? pixels[i - row - channels] : 0;
      const from = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      pixels[i] = raw[y * (row + 1) + 1 + x] + from;
    }
  }
  return { width, height, channels, pixels };
};

const chunk = (type, body) => {
  const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(body.length);
  sum.writeUInt32BE(crc32(named));
  return Buffer.concat([size, named, sum]);
};

/** `image` as a PNG without alpha; it must hide nothing by it. */
const opaque = ({ width, height, channels, pixels }, file) => {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      if (channels === 4 && pixels[i + 3] !== 255) die(`${file} can be seen through at ${x},${y}`);
      pixels.copy(rows, y * (width * 3 + 1) + 1 + x * 3, i, i + 3);
    }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([SIGNATURE, chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
};

const pngsIn = (folder) => {
  const names = readdirSync(folder).filter((name) => name.endsWith(".png"));
  if (names.length === 0) die(`${folder} has no icons`);
  return names;
};

const check = (folder) => {
  const colour = /<rect[^>]*fill="#([0-9a-f]{6})"/i.exec(readFileSync(SVG, "utf8"))[1].toLowerCase();
  const names = pngsIn(folder);
  if (!names.includes("AppIcon-512@2x.png")) die(`${folder} has no icon for the App Store`);
  for (const name of names) {
    const { width, height, channels, pixels } = read(join(folder, name));
    if (channels === 4) die(`${name} has an alpha channel, which App Store Connect refuses`);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x += y === 0 || y === height - 1 ? 1 : width - 1) {
        const i = (y * width + x) * 3;
        const is = pixels.toString("hex", i, i + 3);
        if (is !== colour) die(`${name} is #${is} at its edge (${x},${y}), not #${colour}`);
      }
  }
};

const [what, from, to] = process.argv.slice(2);
if (what === "opaque") pngsIn(from).forEach((name) => writeFileSync(join(to, name), opaque(read(join(from, name)), name)));
else if (what === "check") check(from);
else die("say opaque or check");
