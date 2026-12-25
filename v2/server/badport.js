// port:0 讓系統挑的 port 偶爾落在 fetch／Chromium 拒連的清單上（Node fetch 回 bad port、Electron 回 ERR_UNSAFE_PORT），
// 拿到就關掉同一個 server 再挑一次（CC-48）。清單照 WHATWG Fetch 規格的 bad port。
const BAD = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045,
  4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export const isBadPort = (p) => BAD.has(Number(p));

// server.listen(port, '127.0.0.1')；port 是 0 且拿到 bad port 就重挑（最多 20 次，之後照用）。指定的 port 照用
export async function listenLocal(server, port) {
  for (let i = 0; ; i++) {
    await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    if (port !== 0 || !isBadPort(server.address().port) || i >= 20) return server;
    await new Promise((resolve) => server.close(() => resolve()));
  }
}
