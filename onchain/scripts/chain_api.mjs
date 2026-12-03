// Cổng API chuỗi khuôn Blockfrost: gốc URL + khoá, chọn qua biến môi trường.
// Tệp này KHÔNG import Lucid để kiểm được mà không cần cài gói.
//
//   CHAIN_API_BASE_URL  gốc https, đường dẫn kết thúc `/api` hoặc `/api/v0`. Vắng ⟹ Blockfrost Preprod như cũ.
//   CHAIN_API_KEY       khoá gửi ở header `project_id` của cổng thay thế.
//   CHAIN_API_NETWORK   `preprod`, mạng các kịch bản này dùng; bắt buộc khi đặt BASE_URL.
//
// Lời khai `CHAIN_API_NETWORK` chỉ là lớp đầu. Lớp thứ hai là `assertPreprod`: hỏi `/genesis`
// của chính cổng và so `network_magic`, để một URL Mainnet khai nhầm `preprod` không lọt qua.

export const DEFAULT_BASE_URL = "https://cardano-preprod.blockfrost.io/api/v0";
export const PREPROD_NETWORK_MAGIC = 1;
const SUPPORTED_NETWORK = "preprod";

// Thông báo lỗi không nhắc lại URL thô: nó có thể mang mật khẩu hay khoá trong phần truy vấn.
function normalizeBase(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("CHAIN_API_BASE_URL không phải URL hợp lệ");
  }
  if (url.protocol !== "https:") throw new Error("CHAIN_API_BASE_URL phải dùng https");
  if (url.username || url.password) throw new Error("CHAIN_API_BASE_URL không được mang tên đăng nhập hay mật khẩu");
  if (url.search || url.hash) throw new Error("CHAIN_API_BASE_URL không được có phần truy vấn (?) hay neo (#)");
  let base = url.toString().replace(/\/+$/, "");
  if (base.endsWith("/api")) base += "/v0";
  if (!base.endsWith("/api/v0")) throw new Error("CHAIN_API_BASE_URL phải kết thúc bằng /api hoặc /api/v0");
  return base;
}

/// `{ url, key }` cho Lucid `Blockfrost(url, key)` và cho `fetch` header `project_id`.
/// Khoá Blockfrost cũ chỉ đi với URL mặc định; cổng khác chỉ nhận `CHAIN_API_KEY`.
export function chainApi(env = process.env) {
  const rawBase = env.CHAIN_API_BASE_URL;
  if (!rawBase) {
    // Đặt khoá hay mạng của cổng thay thế mà quên gốc URL: dừng, đừng lặng lẽ chạy Blockfrost.
    if (env.CHAIN_API_KEY || env.CHAIN_API_NETWORK) {
      throw new Error("đã đặt CHAIN_API_KEY hoặc CHAIN_API_NETWORK nhưng thiếu CHAIN_API_BASE_URL");
    }
    const key = env.BLOCKFROST_PROJECT_ID;
    if (!key) throw new Error("thiếu biến môi trường BLOCKFROST_PROJECT_ID");
    return { url: DEFAULT_BASE_URL, key };
  }
  const url = normalizeBase(rawBase);
  const network = env.CHAIN_API_NETWORK;
  if (!network) throw new Error("thiếu biến môi trường CHAIN_API_NETWORK (cần khi đặt CHAIN_API_BASE_URL)");
  if (network !== SUPPORTED_NETWORK) {
    throw new Error(`CHAIN_API_NETWORK=${network} lệch mạng của kịch bản (${SUPPORTED_NETWORK})`);
  }
  const key = env.CHAIN_API_KEY;
  if (!key) throw new Error("thiếu biến môi trường CHAIN_API_KEY (cổng thay thế cần khoá cho evaluate/submit)");
  return { url, key };
}

/// Tên máy của cổng, để in trong thông báo lỗi thay cho URL đầy đủ và khoá.
export const apiHost = (api) => new URL(api.url).host;

/// Đọc JSON từ cổng; lỗi nêu tên máy + đường dẫn + mã HTTP.
export async function chainGet(api, path, fetchImpl = fetch) {
  const res = await fetchImpl(`${api.url}${path}`, {
    headers: { project_id: api.key },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`cổng API chuỗi ${apiHost(api)} ${path}: HTTP ${res.status}`);
  return res.json();
}

/// Ném khi `/genesis` của cổng không phải Preprod.
export function assertPreprodGenesis(api, genesis) {
  if (genesis?.network_magic !== PREPROD_NETWORK_MAGIC) {
    throw new Error(
      `cổng API chuỗi ${apiHost(api)} trả network_magic=${JSON.stringify(genesis?.network_magic)}, ` +
      `kịch bản cần Preprod (${PREPROD_NETWORK_MAGIC})`,
    );
  }
  return genesis;
}

export async function assertPreprod(api, fetchImpl = fetch) {
  return assertPreprodGenesis(api, await chainGet(api, "/genesis", fetchImpl));
}
