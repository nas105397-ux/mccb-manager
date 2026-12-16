// dbStore の自己チェック。`node server/dbStore.test.mjs` で実行する。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMccbStore } from "../dbStore.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mccb-store-test-"));
const defaults = {
  mccbList: [
    { id: "A", room: "R1", category: "C1", name: "設備A", childCards: [{ id: 1, isBorrowed: false, workerName: "" }] },
  ],
  rooms: [],
  categories: [],
  categoryColors: {},
  logs: [],
  logSettings: {},
  requests: [],
  draftRequests: [],
  deviceGroups: [],
  workerNames: [],
  requestHistory: [],
  historySettings: {},
};

try {
  const store = createMccbStore({ dbPath: path.join(dir, "main.sqlite"), defaults });

  // 外側で失敗したら、内側の writeMccbs / writeCollections もまとめて取り消される。
  assert.throws(() =>
    store.transaction(() => {
      store.writeMccbs([{ ...store.readMccb("A"), childCards: [{ id: 1, isBorrowed: true, workerName: "X" }] }]);
      store.writeCollections({ requests: [{ id: "REQ-1" }] });
      throw new Error("途中で停止");
    }),
  );
  assert.equal(store.readMccb("A").childCards[0].isBorrowed, false);
  assert.deepEqual(store.readCollection("requests"), []);
  store.close();

  // seedDefaults: false なら、空の DB にサンプル設備を書き込まない。
  const empty = createMccbStore({ dbPath: path.join(dir, "empty.sqlite"), defaults, seedDefaults: false });
  assert.deepEqual(empty.readAll().mccbList, []);

  // 電気室マップ: 追加・名前変更・画像の読み出し・削除。
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  empty.createRoomMap({ id: "MAP-1", name: "1F", room: "R1", width: 10, height: 5, mime: "image/png", data: png });
  assert.deepEqual(empty.listRoomMaps().map((m) => ({ ...m })), [{ id: "MAP-1", name: "1F", room: "R1", width: 10, height: 5 }]);
  assert.equal(empty.updateRoomMap("MAP-1", { name: "1階", room: "" }), true);
  assert.equal(empty.updateRoomMap("MAP-X", { name: "x", room: "" }), false);
  assert.equal(empty.listRoomMaps()[0].name, "1階");
  assert.deepEqual(Buffer.from(empty.readRoomMapImage("MAP-1").data), png);
  assert.equal(empty.deleteRoomMap("MAP-1"), true);
  assert.deepEqual(empty.listRoomMaps(), []);
  empty.close();
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("ok: トランザクションの入れ子・初期データ投入・電気室マップ");
