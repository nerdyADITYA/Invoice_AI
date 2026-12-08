// Aditya: identify uploads by their first bytes, not the file name or browser-sent type, which can be spoofed.
const TYPES = [
  { mime: 'application/pdf', ext: 'pdf', magic: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
  { mime: 'image/png', ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
];

export const detectFileType = (buffer) => TYPES.find((t) => t.magic.every((byte, i) => buffer[i] === byte)) ?? null;
