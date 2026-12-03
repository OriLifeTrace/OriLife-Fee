// Cổng API chuỗi khuôn Blockfrost: gốc URL + khoá, chọn qua biến môi trường.
// Tệp này KHÔNG import Lucid để kiểm được mà không cần cài gói.
//
//   CHAIN_API_BASE_URL  gốc kèm `/api/v0` (https). Vắng ⟹ Blockfrost Preprod như cũ.
//   CHAIN_API_KEY       khoá gửi ở header `project_id` của cổng thay thế.
//   CHAIN_API_NETWORK   `preprod` — mạng các kịch bản này dùng; bắt buộc khi đặt BASE_URL.

export const DEFAULT_BASE_URL = "https://cardano-preprod.blockfrost.io/api/v0";
const SUPPORTED_NETWORK = "preprod";

function normalizeBase(raw) {
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("CHAIN_API_BASE_URL không phải URL hợp lệ");
  }
  if (url.protocol !== "https:") throw new Error("CHAIN_API_BASE_URL phải dùng https");
  let base = url.toString().replace(/\/+$/, "");
  if (base.endsWith("/api")) base += "/v0";
  return base;
}

/// `{ url, key }` cho Lucid `Blockfrost(url, key)` và cho `fetch` header `project_id`.
/// Khoá Blockfrost cũ chỉ đi với URL mặc định; cổng khác chỉ nhận `CHAIN_API_KEY`.
export function chainApi(env = process.env) {
  const rawBase = env.CHAIN_API_BASE_URL;
  if (!rawBase) {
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
