// 札と送電の安全に関わる API を、一時 DB のサーバーで通しで確かめる。`node server/api.test.mjs` で実行する。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../server.js", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mccb-api-test-"));
let port;
let child;
let cookie = "";

const api = async (method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers: { "Content-Type": "application/json", cookie },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, cookie: res.headers.get("set-cookie"), body: await res.json() };
};

const startServer = async () => {
  child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(port),
      MCCB_DB_PATH: path.join(dir, "main.sqlite"),
      MCCB_BACKUP_DIR: path.join(dir, "backups"),
      MCCB_AUTO_BACKUP_ENABLED: "0",
      MCCB_ADMIN_PASSWORD: "test-only",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; ; i++) {
    try {
      await api("GET", "/api/mccb/version");
      break;
    } catch (error) {
      if (i > 100) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const login = await api("POST", "/api/admin/login", { password: "test-only" });
  cookie = login.cookie.split(";")[0];
};

const stopServer = () =>
  new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill();
  });

const core = async () => (await api("GET", "/api/mccb?core=1")).body;
const device = async (name) => (await core()).mccbList.find((m) => m.name === name);
const cardUrl = (requestId, targetId) =>
  `/api/requests/${requestId}/targets/${encodeURIComponent(targetId)}/card`;
const setPower = (id, isPowerOff) =>
  api("PATCH", `/api/mccb/${encodeURIComponent(id)}/power`, { isPowerOff });
const importDevices = (...names) =>
  api("POST", "/api/admin/mccb-import", {
    entries: names.map((name) => ({ room: "R1", category: "C1", name })),
  });

let sequence = 0;
const issue = async (workerName, targetMccbIds, id = `REQ-${++sequence}`) => {
  const result = await api("POST", "/api/requests", {
    request: { id, workerName, workContent: "点検", targetMccbIds, dummyNames: {} },
  });
  return { ...result, id };
};

before(async () => {
  port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const free = probe.address().port;
      probe.close(() => resolve(free));
    });
  });
  await startServer();
});

after(async () => {
  await stopServer();
  fs.rmSync(dir, { recursive: true, force: true });
});

// 前のテストの依頼と手動貸出を片付け、設備を入れ替える。
beforeEach(async () => {
  const { requests } = await core();
  for (const request of requests) await api("DELETE", `/api/requests/${request.id}`);
  for (const mccb of (await core()).mccbList) {
    for (const card of mccb.childCards.filter((item) => item.isBorrowed)) {
      await api("PATCH", `/api/mccb/${encodeURIComponent(mccb.id)}`, {
        changes: { childCard: { id: card.id, isBorrowed: false } },
      });
    }
  }
  assert.equal((await importDevices("設備X", "ダミー1")).status, 200);
});

test("代わりのダミー札が貸出中なら、元の設備は送電できない", async () => {
  const x = await device("設備X");
  const own = [];
  for (const worker of ["a", "b", "c", "d", "e"]) own.push((await issue(worker, [x.id])).id);
  const sixth = await issue("f", [x.id]);
  assert.equal(sixth.body.request.reservedCards[x.id].displayName, "ダミー1");

  await setPower(x.id, true);
  for (const id of own) await api("DELETE", `/api/requests/${id}`);
  assert.equal((await setPower(x.id, false)).status, 409);

  // 試運転のための一時返却なら、自分の札と同じく送電できる。
  await api("PATCH", cardUrl(sixth.id, x.id), { action: "return" });
  assert.equal((await setPower(x.id, false)).status, 200);
});

test("別の依頼を発行しても、一時返却中の札の持ち主は変わらない", async () => {
  const x = await device("設備X");
  const first = await issue("A", [x.id]);
  await api("PATCH", cardUrl(first.id, x.id), { action: "return" });

  const second = await issue("B", [x.id]);
  assert.equal(second.body.request.reservedCards[x.id].cardNo, 2, "予約中の1番は避ける");
  assert.equal((await device("設備X")).childCards[0].isBorrowed, false);

  await api("PATCH", `/api/mccb/${encodeURIComponent(x.id)}`, {
    changes: { childCard: { id: 1, isBorrowed: true, workerName: "C" } },
  });
  await issue("D", [x.id]);
  assert.deepEqual(
    (await device("設備X")).childCards.slice(0, 4).map((card) => card.workerName),
    ["C", "B", "D", ""],
  );
});

test("同じ依頼番号の再送は二重登録せず、内容が違えば断る", async () => {
  const x = await device("設備X");
  const first = await issue("A", [x.id]);
  const retry = await issue("A", [x.id], first.id);
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body.request.reservedCards, first.body.request.reservedCards);
  assert.equal(retry.body.previewItems[0].cardLabel, "子札 No.1");
  assert.equal(retry.body.changedMccbs[0].childCards[0].workerName, "A");
  assert.equal((await issue("B", [x.id], first.id)).status, 409);

  assert.equal((await core()).requests.length, 1);
  await api("DELETE", `/api/requests/${first.id}`);
  assert.equal((await device("設備X")).childCards.some((card) => card.isBorrowed), false);
});

test("発行中の依頼か貸出中の札があれば、CSV取込と設備削除を断る", async () => {
  const x = await device("設備X");
  const removeX = () => api("DELETE", `/api/mccbs/${encodeURIComponent(x.id)}`);

  const request = await issue("A", [x.id]);
  assert.equal((await importDevices("設備Y")).status, 409);
  assert.equal((await removeX()).status, 409);
  // 札を一時返却していても、依頼が続いている間は消さない。
  await api("PATCH", cardUrl(request.id, x.id), { action: "return" });
  assert.equal((await removeX()).status, 409);
  await api("DELETE", `/api/requests/${request.id}`);

  await api("PATCH", `/api/mccb/${encodeURIComponent(x.id)}`, {
    changes: { childCard: { id: 1, isBorrowed: true, workerName: "手動" } },
  });
  assert.equal((await importDevices("設備Y")).status, 409);
  assert.equal((await removeX()).status, 409);
  await api("PATCH", `/api/mccb/${encodeURIComponent(x.id)}`, {
    changes: { childCard: { id: 1, isBorrowed: false } },
  });
  assert.equal((await removeX()).status, 200);
});

test("一部返却した札だけが空き、残りは完了で返る", async () => {
  const x = await device("設備X");
  const dummy = await device("ダミー1");
  const { id } = await issue("A", [x.id, dummy.id]);
  const giveBack = (targetMccbIds) =>
    api("PATCH", `/api/requests/${id}/targets/return`, { targetMccbIds });

  assert.equal((await giveBack([x.id])).status, 200);
  assert.equal((await device("設備X")).childCards[0].isBorrowed, false);
  assert.equal((await device("ダミー1")).childCards[0].workerName, "A");
  // 最後の1台は一部返却ではなく完了で終える。
  assert.equal((await giveBack([dummy.id])).status, 400);

  assert.equal((await api("DELETE", `/api/requests/${id}`)).status, 200);
  assert.equal((await device("ダミー1")).childCards[0].isBorrowed, false);
  assert.equal((await api("GET", "/api/request-history")).body.items[0].id, id);
});

test("復旧すると、札・依頼・スリープ設定・電気室マップがバックアップ時点に戻る", async () => {
  const saveSleep = (idleMinutes) =>
    api("PATCH", "/api/admin/kiosk-sleep", { kioskSleepSettings: { mode: "idle", idleMinutes } });
  const x = await device("設備X");
  const request = await issue("A", [x.id]);
  await saveSleep(77);
  await api("PUT", "/api/admin/room-map-settings", { mode: "image" });
  const added = await api("POST", "/api/admin/room-maps", {
    name: "1F",
    room: "",
    width: 1,
    height: 1,
    image: "data:image/png;base64,iVBORw0KGgo=",
  });
  assert.equal(added.status, 200);
  const backup = await api("POST", "/api/admin/backups");

  await api("DELETE", `/api/requests/${request.id}`);
  await saveSleep(11);
  await api("PUT", "/api/admin/room-map-settings", { mode: "svg" });
  await api("DELETE", `/api/admin/room-maps/${added.body.maps.at(-1).id}`);

  const restored = await api("POST", "/api/admin/backups/restore", {
    fileName: backup.body.backup.fileName,
  });
  assert.equal(restored.status, 200);
  assert.equal((await core()).requests[0].id, request.id);
  assert.equal((await device("設備X")).childCards[0].workerName, "A");
  assert.equal((await api("GET", "/api/admin/kiosk-sleep")).body.kioskSleepSettings.idleMinutes, 77);
  const maps = (await api("GET", "/api/room-maps")).body;
  assert.equal(maps.mode, "image");
  assert.deepEqual(maps.maps.map((map) => map.name), ["1F"]);
});

test("古い画面から電気室や区分を保存しても、消した設備は復活せず、増えた設備も残る", async () => {
  const { mccbList: stale, rooms, categories } = await core();
  await api("DELETE", `/api/mccbs/${encodeURIComponent(stale[0].id)}`);
  await api("POST", "/api/mccbs", { mccb: { room: "R1", category: "C1", name: "設備N" } });
  const renamed = stale.map((mccb) => ({ ...mccb, room: "R2", category: "C2" }));

  const byRoom = await api("PATCH", "/api/admin/rooms", { rooms, mccbList: renamed });
  const byCategory = await api("PATCH", "/api/admin/categories", { categories, mccbList: renamed });
  for (const list of [byRoom.body.mccbList, byCategory.body.mccbList, (await core()).mccbList]) {
    assert.deepEqual(list.map((mccb) => mccb.name), ["ダミー1", "設備N"]);
  }
  const dummy = await device("ダミー1");
  assert.deepEqual([dummy.room, dummy.category], ["R2", "C2"]);
});

test("設備を0件にして再起動しても、ほかのデータは残る", async () => {
  await api("PATCH", "/api/admin/worker-names", { workerNames: ["山田"], logMessage: "登録" });
  for (const mccb of (await core()).mccbList) {
    await api("DELETE", `/api/mccbs/${encodeURIComponent(mccb.id)}`);
  }
  await stopServer();
  await startServer();
  const data = await core();
  assert.deepEqual(data.mccbList, []);
  assert.deepEqual(data.workerNames, ["山田"]);
});
