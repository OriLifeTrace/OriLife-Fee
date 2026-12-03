// Nền chung cho mọi kịch bản chạy trên Preprod.
//
// Nguyên tắc: KHÔNG kịch bản nào tự khai một địa chỉ hay một băm script. Mọi thứ suy ra
// từ `plutus.json` do `aiken build` sinh, nên bản trên chuỗi và bản trong mã không thể
// lệch nhau mà không ai biết.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertPreprod, chainApi } from "./chain_api.mjs";
import {
  Lucid, Blockfrost, applyParamsToScript, validatorToAddress,
  validatorToScriptHash, validatorToRewardAddress, paymentCredentialOf, fromText, Constr,
} from "@lucid-evolution/lucid";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, "..");
/// Bộ chạy giả lập (`lifecycle_emulator.mjs`) trỏ tệp trạng thái sang tệp tạm để không
/// đụng nhật ký Preprod thật.
export const STATE_FILE = process.env.ORILIFE_FEE_STATE_FILE ?? join(HERE, "deployed_preprod.json");

export const NETWORK = "Preprod";

/// Bí mật đi vào tiến trình qua biến môi trường do người chạy đặt ngay trước lệnh. Kịch bản
/// nhận GIÁ TRỊ, không biết bí mật được cất ở đâu, và không tự mở chỗ cất nào.
function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`thiếu biến môi trường ${name}`);
  return value;
}

// ── Tham số chính sách ───────────────────────────────────────────────────────
// Các con số dưới đây là TOÀN BỘ chính sách phí, và chúng nằm trong tham số biên dịch
// chứ không nằm trong một biến môi trường nào — đổi chúng là đổi địa chỉ hợp đồng, tức
// là không đổi lén được. Đây là giá trị thử của instance Preprod.

/// 10% dòng vào là nghĩa vụ nộp lại kho bạc Cardano.
export const SKIM_BPS = 1_000;

/// Sàn tỉ giá: mỗi 1 RING rời kho tạm phải kéo theo tối thiểu ngần này lovelace vào
/// kho bạc. Đây là con số quản trị chặn đáy, không phải giá thị trường.
export const MIN_LOVELACE_PER_RING = 10_000;

/// Giá mở phiên đấu giá giảm dần (10× sàn). Giá mỗi RING đi thẳng từ đây xuống sàn trong
/// `DECAY_MS`; người gọi `Donate` sớm trả gần giá mở, nên không còn quyền chọn miễn phí ở sàn.
export const START_LOVELACE_PER_RING = 100_000;

/// Độ dài phiên đấu giá: 7 ngày.
export const DECAY_MS = 604_800_000;

/// Độ rộng tối đa của khoảng hiệu lực giao dịch `Skim`. `listed_at` = cận trên của khoảng
/// đó, nên phiên mở trong vòng một giờ kể từ lúc trích: không lùi được, không đẩy xa được.
export const LISTING_WINDOW_MS = 3_600_000;

/// Lượng nhả tối thiểu mỗi lần `Donate` (đơn vị nhỏ nhất): `released >= min(held, LOT_MIN)`.
/// Không có nó thì nối chuỗi `Donate` 1 đơn vị giữ chặt ô kho tạm, chặn người mua khác cho
/// tới khi giá về sàn.
export const LOT_MIN = 10_000_000_000n;

/// Tên NFT định danh sổ kho phí. Phải khớp `types.ak` ▸ `vault_nft_name`.
export const VAULT_NFT_NAME = "orilife-fee-vault";

/// Một RING nguyên = 10⁹ đơn vị nhỏ nhất (`nanoring`).
export const RING_SCALE = 1_000_000_000n;

export const TEST_RING_NAME = "tRING";

export function blueprint() {
  const path = join(ROOT, "orilife_treasury", "plutus.json");
  if (!existsSync(path)) {
    throw new Error(`chưa có ${path} — chạy 'aiken build' trong onchain/orilife_treasury trước`);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

export function compiledCode(title) {
  const found = blueprint().validators.find((v) => v.title === title);
  if (!found) throw new Error(`không thấy validator '${title}' trong plutus.json`);
  return found.compiledCode;
}

export async function connect() {
  // Bộ chạy giả lập cài sẵn một Lucid nối Emulator; có nó thì không đọc khoá, không gọi mạng.
  if (globalThis.__ORILIFE_FEE_LUCID__) return globalThis.__ORILIFE_FEE_LUCID__;
  const api = chainApi();
  await assertPreprod(api);
  const lucid = await Lucid(new Blockfrost(api.url, api.key), NETWORK);
  lucid.selectWallet.fromSeed(requireEnv("OPERATOR_SEED"));
  return lucid;
}

export function state() {
  return existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
}

export function saveState(patch) {
  const next = { ...state(), ...patch };
  writeFileSync(STATE_FILE, JSON.stringify(next, null, 2) + "\n");
  return next;
}

/// Trường dùng chung cho mọi instance (ví, đồng RING thử) — mọi trường khác ở gốc tệp
/// trạng thái thuộc về instance kho đang mở.
const SHARED_KEYS = new Set([
  "network", "wallet", "operatorKeyHash", "ringPolicy", "ringName", "ringUnit", "mintTx",
  "previous", "closed", "strayOpen",
]);

/// Trường đồng RING chụp kèm mỗi instance khi dời vào `closed`: RING đổi được giữa hai
/// instance (`02` nhận RING qua biến môi trường), nên bản lưu phải tự mang đồng nó đã dùng.
const RING_KEYS = ["ringPolicy", "ringName", "ringUnit", "mintTx"];

/// Tệp trạng thái là NHẬT KÝ những gì đã chạy trên Preprod, không chỉ là con trỏ tới
/// instance hiện tại. Trước khi mở instance mới: instance ở gốc tệp đã đóng thì dời
/// nguyên trạng vào `closed` (giữ thứ tự, kèm đồng RING nó dùng); chưa đóng thì dừng — mở
/// kho mới khi kho cũ còn tài sản là bỏ lại tài sản đó.
export function archiveClosedInstance() {
  const s = state();
  const own = Object.keys(s).filter((k) => !SHARED_KEYS.has(k));
  if (own.length === 0) return s;
  if (!s.closeTx) {
    throw new Error("instance ở gốc tệp trạng thái chưa đóng — chạy 06_close_vault.mjs trước");
  }
  const archived = Object.fromEntries(
    [...RING_KEYS.filter((k) => k in s), ...own].map((k) => [k, s[k]]),
  );
  const next = Object.fromEntries(Object.entries(s).filter(([k]) => SHARED_KEYS.has(k)));
  next.closed = [...(s.closed ?? []), archived];
  writeFileSync(STATE_FILE, JSON.stringify(next, null, 2) + "\n");
  return next;
}

/// Dựng các hợp đồng từ tham số. Thứ tự bắt buộc: kho tạm → kho phí (nhận băm kho tạm và
/// `seed`) → hộp thư phí (nhận băm kho phí). Ngược lại là vòng tròn.
///
/// `seed` = `{ txHash, outputIndex }` của một UTxO ví mà giao dịch mở kho sẽ tiêu. Nó làm
/// NFT sổ thành đúc-một-lần: tiêu xong thì không giao dịch nào thoả `Open` được nữa. Nên
/// `seed` phải được chọn và GHI vào tệp trạng thái TRƯỚC khi mở kho (`02_open_vault.mjs`).
///
/// Khoá vận hành KHÔNG còn là tham số kho: nó nằm trong datum ô sổ (`schemas.mjs` ▸
/// `VaultDatum.operator_key`), nên xoay khoá không đổi băm kho, NFT sổ hay địa chỉ hộp thư.
///
/// `ringName` là tên tài sản dạng HEX (đúng bytes trên chuỗi), không phải chữ: tên RING thật
/// là 28 byte không đọc được thành chữ, nên mã hoá chữ→hex ở đây sẽ ra một đồng khác mà không
/// ai báo. Tệp trạng thái cũ còn ghi `"tCARP"` (tên đồng thử trước đợt đổi tên CARP → RING) dạng chữ thì dừng ở đây, không đoán.
export function buildScripts({ ringPolicy, ringName, seed }) {
  if (!seed) throw new Error("thiếu `seed` — chạy 02_open_vault.mjs để chọn và ghi seed trước");
  if (!/^[0-9a-f]{56}$/.test(ringPolicy ?? "")) {
    throw new Error(`ringPolicy phải là 56 ký tự hex, đang là '${ringPolicy}'`);
  }
  if (!/^(?:[0-9a-f]{2}){0,32}$/.test(ringName ?? "-")) {
    throw new Error(`ringName phải là tên tài sản dạng hex (≤32 byte), đang là '${ringName}'`);
  }
  const nameHex = ringName;

  const escrowScript = {
    type: "PlutusV3",
    script: applyParamsToScript(compiledCode("donation_escrow.donation_escrow.spend"), [
      ringPolicy,
      nameHex,
      BigInt(MIN_LOVELACE_PER_RING),
      BigInt(START_LOVELACE_PER_RING),
      BigInt(DECAY_MS),
      LOT_MIN,
    ]),
  };
  const escrowHash = validatorToScriptHash(escrowScript);

  const vaultScript = {
    type: "PlutusV3",
    script: applyParamsToScript(compiledCode("fee_vault.fee_vault.spend"), [
      ringPolicy,
      nameHex,
      BigInt(SKIM_BPS),
      escrowHash,
      BigInt(LISTING_WINDOW_MS),
      new Constr(0, [seed.txHash, BigInt(seed.outputIndex)]),
    ]),
  };
  const vaultHash = validatorToScriptHash(vaultScript);

  const inboxScript = {
    type: "PlutusV3",
    script: applyParamsToScript(compiledCode("fee_inbox.fee_inbox.spend"), [
      ringPolicy,
      nameHex,
      vaultHash,
    ]),
  };

  return {
    escrowScript,
    escrowHash,
    escrowAddress: validatorToAddress(NETWORK, escrowScript),
    vaultScript,
    vaultHash,
    vaultAddress: validatorToAddress(NETWORK, vaultScript),
    // Chính sách của NFT sổ = băm kho phí (validator hai mặt mint + spend).
    vaultNftUnit: vaultHash + fromText(VAULT_NFT_NAME),
    inboxScript,
    inboxHash: validatorToScriptHash(inboxScript),
    inboxAddress: validatorToAddress(NETWORK, inboxScript),
    // Cùng script, vai stake credential: lượt gom rút 0 lovelace từ đây để mặt `withdraw`
    // chạy MỘT lần cho cả lô (mẫu withdraw-zero); credential phải được đăng ký một lần.
    inboxRewardAddress: validatorToRewardAddress(NETWORK, inboxScript),
    ringUnit: ringPolicy + nameHex,
  };
}

/// Ô sổ kho phí là UTxO DUY NHẤT giữ NFT sổ. Các UTxO khác ở cùng địa chỉ là ô lạc (gửi
/// nhầm): chúng được gom vào sổ qua `Collect`, không được đọc như sổ.
export function splitVaultUtxos(utxos, vaultNftUnit) {
  const ledger = utxos.filter((u) => (u.assets[vaultNftUnit] ?? 0n) === 1n);
  if (ledger.length !== 1) {
    throw new Error(`phải có đúng 1 ô sổ giữ NFT ở địa chỉ kho, đang thấy ${ledger.length}`);
  }
  return { ledger: ledger[0], strays: utxos.filter((u) => u !== ledger[0]) };
}

/// Ô ở địa chỉ permissionless (hộp thư, địa chỉ kho) mà kịch bản được phép nhặt. Ai cũng gửi
/// được vào những địa chỉ đó, nên nhặt mù là để người ngoài quyết giao dịch của mình có dựng
/// được không: ô mang băm datum không ai có tiền ảnh bị sổ cái bác ở phase-1, ô mang reference
/// script lớn đội phí và chạm trần kích thước. Chỉ nhặt ô CÓ RING, xếp RING giảm dần, cắt ở
/// `limit` — ô bị bỏ lại không mất gì, lượt sau vẫn gom được.
export function sweepable(utxos, ringUnit, limit) {
  const ringOf = (u) => u.assets[ringUnit] ?? 0n;
  const ok = utxos.filter((u) => ringOf(u) > 0n && !u.scriptRef && !(u.datumHash && !u.datum));
  ok.sort((a, b) => (ringOf(b) > ringOf(a) ? 1 : ringOf(b) < ringOf(a) ? -1 : 0));
  return { picked: ok.slice(0, limit), skipped: utxos.length - Math.min(ok.length, limit) };
}

/// Khoản nộp kho bạc tối thiểu cho `released` đơn vị RING rời kho tạm tại thời điểm `t`
/// (POSIX ms, = cận dưới khoảng hiệu lực của giao dịch `Donate`). Chép từ
/// `donation_escrow.ak` — công thức đấu giá giảm dần, MỘT lần làm tròn lên; lệch với bản
/// trên chuỗi thì nút mạng từ chối giao dịch, không có gì mất.
export function requiredDonation(released, listedAt, t) {
  const floor = BigInt(MIN_LOVELACE_PER_RING);
  const start = BigInt(START_LOVELACE_PER_RING);
  const decay = BigInt(DECAY_MS);
  const elapsed = BigInt(t) - BigInt(listedAt);
  const remaining = elapsed <= 0n ? decay : elapsed >= decay ? 0n : decay - elapsed;
  const numerator = released * (floor * decay + (start - floor) * remaining);
  const denominator = RING_SCALE * decay;
  return (numerator + denominator - 1n) / denominator;
}

export function keyHashOf(address) {
  return paymentCredentialOf(address).hash;
}

export function explorer(txHash) {
  return `https://preprod.cardanoscan.io/transaction/${txHash}`;
}

/// Trần chờ một giao dịch vào khối. `lucid.awaitTx` tự nó hỏi mãi không dừng; quá trần thì ném
/// lỗi thay vì treo kịch bản. 10 phút ≈ 30 khối Preprod — giao dịch đã vào mempool mà chưa vào khối
/// sau ngần ấy là chuyện bất thường cần người xem.
export const AWAIT_TX_TIMEOUT_MS = 600_000;

export async function awaitTx(lucid, txHash, label, timeoutMs = AWAIT_TX_TIMEOUT_MS) {
  process.stdout.write(`  ${label} chờ xác nhận `);
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} ${txHash} chưa vào khối sau ${timeoutMs / 1000} s — dừng; xem lại trên ${explorer(txHash)}`)),
      timeoutMs,
    );
  });
  try {
    const ok = await Promise.race([lucid.awaitTx(txHash), timeout]);
    if (ok !== true) throw new Error(`${label} ${txHash}: awaitTx trả ${JSON.stringify(ok)}, không xác nhận được`);
    console.log("xong");
    return true;
  } catch (e) {
    console.log("THẤT BẠI");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
