// Cổng API chuỗi khuôn Blockfrost: gốc URL + khoá, chọn qua biến môi trường.
// Tệp này KHÔNG import Lucid để kiểm được mà không cần cài gói.
//
//   CHAIN_API_BASE_URL  gốc https, đường dẫn kết thúc `/api`, `/api/v0` hoặc `/api/v0/preprod`; bắt buộc.
//   CHAIN_API_KEY       khoá của đúng cổng đó, gửi ở header `project_id`; bắt buộc.
//   CHAIN_API_NETWORK   `preprod`, mạng các kịch bản này dùng; bắt buộc.
//
// Không có gốc mặc định: quên hay gõ sai tên BASE_URL mà vẫn chạy thì khoá của cổng này bị gửi
// sang cổng khác.
//
// Lời khai `CHAIN_API_NETWORK` chỉ là lớp đầu. Lớp thứ hai là `assertPreprod`: hỏi `/genesis`
// của chính cổng và so `network_magic`, để một URL Mainnet khai nhầm `preprod` không lọt qua.

/// Gốc VeData Preprod, nêu trong thông báo lỗi và README; không tự dùng thay gốc bị thiếu.
export const VEDATA_PREPROD_URL = "https://preprod-api.vedata.io/api/v0/preprod";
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
  if (!/\/api\/v0(\/preprod)?$/.test(base)) {
    throw new Error("CHAIN_API_BASE_URL phải kết thúc bằng /api, /api/v0 hoặc /api/v0/preprod");
  }
  return base;
}

/// `{ url, key }` cho Lucid `Blockfrost(url, key)` (tên lớp là khuôn API, không phải nhà cung cấp)
/// và cho `fetch` header `project_id`.
export function chainApi(env = process.env) {
  const rawBase = env.CHAIN_API_BASE_URL;
  if (!rawBase) throw new Error(`thiếu biến môi trường CHAIN_API_BASE_URL (VeData Preprod: ${VEDATA_PREPROD_URL})`);
  const url = normalizeBase(rawBase);
  const network = env.CHAIN_API_NETWORK;
  if (!network) throw new Error("thiếu biến môi trường CHAIN_API_NETWORK");
  if (network !== SUPPORTED_NETWORK) {
    throw new Error(`CHAIN_API_NETWORK=${network} lệch mạng của kịch bản (${SUPPORTED_NETWORK})`);
  }
  const key = env.CHAIN_API_KEY;
  if (!key) throw new Error("thiếu biến môi trường CHAIN_API_KEY (cổng API chuỗi cần khoá để đọc và nộp giao dịch)");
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
