import { test } from "vitest";
import assert from "node:assert/strict";

// Cổng API chuỗi của kịch bản onchain (`onchain/scripts/chain_api.mjs`): mặc định VeData Preprod,
// đổi sang cổng khác bằng CHAIN_API_BASE_URL + CHAIN_API_NETWORK + CHAIN_API_KEY.
const mod: any = await import(/* @vite-ignore */ new URL("../onchain/scripts/chain_api.mjs", import.meta.url).href);
const chainApi: (env: Record<string, string | undefined>) => { url: string; key: string } = mod.chainApi;
const DEFAULT_BASE_URL: string = mod.DEFAULT_BASE_URL;

const NEW = "https://cnode-preprod.lampnet.cloud/api/v0";
const full = (extra: Record<string, string | undefined> = {}) => ({
  CHAIN_API_BASE_URL: NEW, CHAIN_API_NETWORK: "preprod", CHAIN_API_KEY: "cnode-key", ...extra,
});

test("mặc định: VeData Preprod + CHAIN_API_KEY", () => {
  assert.equal(DEFAULT_BASE_URL, "https://preprod-api.vedata.io/api/v0/preprod");
  assert.deepEqual(chainApi({ CHAIN_API_KEY: "k1" }), { url: DEFAULT_BASE_URL, key: "k1" });
  assert.deepEqual(chainApi({ CHAIN_API_KEY: "k1", CHAIN_API_NETWORK: "preprod" }), { url: DEFAULT_BASE_URL, key: "k1" });
});

test("mặc định mà khai mạng khác thì ném", () => {
  assert.throws(() => chainApi({ CHAIN_API_KEY: "k1", CHAIN_API_NETWORK: "mainnet" }), /lệch mạng/);
});

test("chỉ còn khoá Blockfrost cũ thì ném, không gửi nó đi đâu", () => {
  assert.throws(() => chainApi({ BLOCKFROST_PROJECT_ID: "bf-secret" }),
    (e: Error) => /CHAIN_API_KEY/.test(e.message) && !e.message.includes("bf-secret"));
});

test("nhận gốc có tên mạng ở cuối; từ chối mạng khác", () => {
  assert.equal(chainApi(full({ CHAIN_API_BASE_URL: DEFAULT_BASE_URL + "/" })).url, DEFAULT_BASE_URL);
  assert.throws(() => chainApi(full({ CHAIN_API_BASE_URL: "https://api.vedata.io/api/v0/mainnet" })), /\/api\/v0/);
});

test("override: dùng URL + CHAIN_API_KEY", () => {
  assert.deepEqual(chainApi(full()), { url: NEW, key: "cnode-key" });
});

test("cắt dấu / cuối; thêm /v0 khi kết thúc bằng /api", () => {
  assert.equal(chainApi(full({ CHAIN_API_BASE_URL: NEW + "//" })).url, NEW);
  assert.equal(chainApi(full({ CHAIN_API_BASE_URL: "https://cnode-preprod.lampnet.cloud/api/" })).url, NEW);
  assert.equal(chainApi(full({ CHAIN_API_BASE_URL: "https://cnode-preprod.lampnet.cloud/api" })).url, NEW);
});

test("từ chối http và URL rác", () => {
  assert.throws(() => chainApi(full({ CHAIN_API_BASE_URL: "http://cnode-preprod.lampnet.cloud/api/v0" })), /https/);
  assert.throws(() => chainApi(full({ CHAIN_API_BASE_URL: "không phải url" })), /URL/);
});

test("mạng lệch hoặc thiếu thì ném", () => {
  assert.throws(() => chainApi(full({ CHAIN_API_NETWORK: "preview" })), /lệch mạng/);
  assert.throws(() => chainApi(full({ CHAIN_API_NETWORK: "mainnet" })), /lệch mạng/);
  assert.throws(() => chainApi(full({ CHAIN_API_NETWORK: undefined })), /CHAIN_API_NETWORK/);
});

test("thiếu CHAIN_API_KEY thì ném, và KHÔNG rơi về khoá Blockfrost", () => {
  const env = full({ CHAIN_API_KEY: undefined, BLOCKFROST_PROJECT_ID: "bf-secret" });
  assert.throws(() => chainApi(env), /CHAIN_API_KEY/);
});

test("khoá Blockfrost không rò sang host khác", () => {
  const out = chainApi(full({ BLOCKFROST_PROJECT_ID: "bf-secret" }));
  assert.equal(out.key, "cnode-key");
  assert.ok(!JSON.stringify(out).includes("bf-secret"));
});

test("từ chối URL mang mật khẩu, truy vấn hay neo, và không in lại URL thô", () => {
  for (const bad of [
    "https://user:pw-secret@cnode-preprod.lampnet.cloud/api/v0",
    "https://cnode-preprod.lampnet.cloud/api/v0?key=pw-secret",
    "https://cnode-preprod.lampnet.cloud/api/v0#pw-secret",
  ]) {
    assert.throws(() => chainApi(full({ CHAIN_API_BASE_URL: bad })), (e: Error) => !e.message.includes("pw-secret"));
  }
});

test("đường dẫn phải kết thúc bằng /api hoặc /api/v0", () => {
  assert.throws(() => chainApi(full({ CHAIN_API_BASE_URL: "https://cnode-preprod.lampnet.cloud" })), /\/api\/v0/);
  assert.throws(() => chainApi(full({ CHAIN_API_BASE_URL: "https://cnode-preprod.lampnet.cloud/v0" })), /\/api\/v0/);
});

test("genesis phải là Preprod (network_magic 1)", () => {
  const api = chainApi(full());
  assert.throws(() => mod.assertPreprodGenesis(api, { network_magic: 764824073 }), /network_magic=764824073/);
  assert.throws(() => mod.assertPreprodGenesis(api, {}), /network_magic/);
  assert.equal(mod.assertPreprodGenesis(api, { network_magic: 1 }).network_magic, 1);
});

test("chainGet: gửi khoá ở header project_id; lỗi nêu tên máy, không nêu khoá", async () => {
  const api = chainApi(full());
  let seen: any;
  const ok = async (url: string, init: any) => { seen = { url, init }; return { ok: true, json: async () => ({ network_magic: 1 }) }; };
  await mod.assertPreprod(api, ok);
  assert.equal(seen.url, NEW + "/genesis");
  assert.equal(seen.init.headers.project_id, "cnode-key");
  const fail = async () => ({ ok: false, status: 403 });
  await assert.rejects(mod.chainGet(api, "/genesis", fail),
    (e: Error) => /cnode-preprod\.lampnet\.cloud \/genesis: HTTP 403/.test(e.message) && !e.message.includes("cnode-key"));
  const mainnet = async () => ({ ok: true, json: async () => ({ network_magic: 764824073 }) });
  await assert.rejects(mod.assertPreprod(api, mainnet), /Preprod/);
});
