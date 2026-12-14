import sharp from 'sharp';
import fs from 'fs';

// 读取原始图片（JPEG），转为多尺寸 PNG 并生成 ICO
const sizes = [16, 32, 48, 64, 128, 256];

async function main() {
  const input = 'build/icon.png'; // 实际是 JPEG

  // 先转一份真正的 PNG 覆盖回去
  await sharp(input).png().toFile('build/icon_real.png');
  fs.renameSync('build/icon_real.png', 'build/icon.png');
  console.log('✅ icon.png 已转为真正的 PNG 格式');

  // 生成各尺寸 PNG buffer
  const images = await Promise.all(
    sizes.map(async (s) => {
      const buf = await sharp(input).resize(s, s).png().toBuffer();
      return { size: s, buf };
    })
  );

  // 手工拼装 ICO 文件格式
  // ICO header: 6 bytes
  // ICO directory entries: 16 bytes each
  // Then image data
  const numImages = images.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const dirSize = dirEntrySize * numImages;
  let dataOffset = headerSize + dirSize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type: ICO
  header.writeUInt16LE(numImages, 4);

  const dirEntries = [];
  const dataBuffers = [];

  for (const img of images) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(img.size >= 256 ? 0 : img.size, 0); // Width (0 = 256)
    entry.writeUInt8(img.size >= 256 ? 0 : img.size, 1); // Height
    entry.writeUInt8(0, 2);  // Color palette
    entry.writeUInt8(0, 3);  // Reserved
    entry.writeUInt16LE(1, 4);  // Color planes
    entry.writeUInt16LE(32, 6); // Bits per pixel
    entry.writeUInt32LE(img.buf.length, 8);  // Image data size
    entry.writeUInt32LE(dataOffset, 12); // Data offset
    
    dirEntries.push(entry);
    dataBuffers.push(img.buf);
    dataOffset += img.buf.length;
  }

  const ico = Buffer.concat([header, ...dirEntries, ...dataBuffers]);
  fs.writeFileSync('build/icon.ico', ico);
  console.log(`✅ icon.ico 已生成 (${(ico.length / 1024).toFixed(1)} KB, ${numImages} 个尺寸)`);
}

main().catch(console.error);
