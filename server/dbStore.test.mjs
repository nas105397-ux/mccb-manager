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
  empty.close();
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("ok: トランザクションの入れ子と初期データ投入");
