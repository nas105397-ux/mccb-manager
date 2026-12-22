// 発行中ダミー札の注記集計の自己チェック。`node src/shared/mccbViewUtils.test.mjs` で実行する。
import assert from "node:assert/strict";
import { applyMccbChanges, createActiveDummyUsageMap, createBorrowedCountMap } from "./mccbViewUtils.js";

const mccbList = [
  { id: "B", name: "設備B", room: "R1" },
  { id: "DUMMY0", name: "ダミー0", room: "R1" },
  { id: "DUMMY1", name: "ダミー1", room: "R1" },
];

// 退避割当は元設備名を出すが、代替名を引き継げないので相乗り用の名称は持たない。
{
  const usage = createActiveDummyUsageMap(
    [{ reservedCards: { B: { actualMccbId: "DUMMY0", cardNo: 1 } } }],
    mccbList,
  );
  assert.deepEqual(usage.get("DUMMY0"), { label: "設備B", sharableName: "" });
  assert.equal(usage.has("DUMMY1"), false);
}

// ダミー直接指定は入力された代替名を出し、そのまま引き継げば同じ親札を共有できる。
{
  const usage = createActiveDummyUsageMap(
    [
      {
        reservedCards: {
          DUMMY0: { actualMccbId: "DUMMY0", cardNo: 1, customDummyName: "設備Z" },
        },
      },
    ],
    mccbList,
  );
  assert.deepEqual(usage.get("DUMMY0"), { label: "設備Z", sharableName: "設備Z" });
}

// 同じダミーに複数依頼が乗っていても、設備名は重複させずに並べる。
{
  const usage = createActiveDummyUsageMap(
    [
      {
        reservedCards: {
          DUMMY0: { actualMccbId: "DUMMY0", cardNo: 1, customDummyName: "設備Z" },
        },
      },
      {
        reservedCards: {
          DUMMY0: { actualMccbId: "DUMMY0", cardNo: 2, customDummyName: "設備Z" },
          B: { actualMccbId: "DUMMY1", cardNo: 1 },
        },
      },
    ],
    mccbList,
  );
  assert.deepEqual(usage.get("DUMMY0"), { label: "設備Z", sharableName: "設備Z" });
  assert.deepEqual(usage.get("DUMMY1"), { label: "設備B", sharableName: "" });
}

// 指定ダミーが埋まって別ダミーへ振り替えられた場合も、元ダミー名ではなく代替名を出す。
{
  const usage = createActiveDummyUsageMap(
    [
      { reservedCards: { B: { actualMccbId: "DUMMY0", cardNo: 1 } } },
      {
        reservedCards: {
          DUMMY0: { actualMccbId: "DUMMY1", cardNo: 1, customDummyName: "設備Z" },
        },
      },
    ],
    mccbList,
  );
  assert.deepEqual(usage.get("DUMMY0"), { label: "設備B", sharableName: "" });
  assert.deepEqual(usage.get("DUMMY1"), { label: "設備Z", sharableName: "設備Z" });
}

// ダミーを経由しない予約は注記せず、代替名未入力のダミーは使用中だけ伝える。
{
  const usage = createActiveDummyUsageMap(
    [
      {
        reservedCards: {
          B: { actualMccbId: "B", cardNo: 1 },
          DUMMY0: { actualMccbId: "DUMMY0", cardNo: 1 },
          C: { actualMccbId: null, cardNo: null },
        },
      },
    ],
    mccbList,
  );
  assert.equal(usage.size, 1);
  assert.deepEqual(usage.get("DUMMY0"), { label: "名称未入力", sharableName: "" });
}

console.log("ok: 発行中ダミー札の注記集計");

// 古い画面からの変更でも、指定外の子札と停電状態は最新のまま残る。
{
  const latest = {
    id: "A",
    name: "設備A",
    isPowerOff: true,
    childCards: [
      { id: 1, isBorrowed: false, workerName: "" },
      { id: 2, isBorrowed: true, workerName: "Bさん" },
    ],
  };

  const borrowed = applyMccbChanges(latest, {
    childCard: { id: 1, isBorrowed: true, workerName: "Aさん" },
    isPowerOff: false,
  });
  assert.deepEqual(borrowed.childCards[1], { id: 2, isBorrowed: true, workerName: "Bさん" });
  assert.deepEqual(borrowed.childCards[0], { id: 1, isBorrowed: true, workerName: "Aさん" });
  assert.equal(borrowed.isPowerOff, true);

  const renamed = applyMccbChanges(latest, { name: "設備A改" });
  assert.equal(renamed.name, "設備A改");
  assert.equal(renamed.childCards, latest.childCards);
}

console.log("ok: 設備更新の部分マージ");

// 退避先ダミーの貸出札は元設備の未返却として数え、一時返却・別人への貸出・ダミー直接指定は数えない。
{
  const card = (isBorrowed, workerName = "") => ({ id: 1, isBorrowed, workerName });
  const countB = (dummyCard) =>
    createBorrowedCountMap(
      [
        { id: "B", name: "設備B", childCards: [card(false)] },
        { id: "DUMMY0", name: "ダミー0", childCards: [dummyCard] },
        { id: "DUMMY1", name: "ダミー1", childCards: [card(false)] },
      ],
      [
        {
          workerName: "甲",
          reservedCards: {
            B: { actualMccbId: "DUMMY0", cardNo: 1 },
            DUMMY1: { actualMccbId: "DUMMY0", cardNo: 1, customDummyName: "設備Z" },
          },
        },
      ],
    );
  assert.deepEqual(countB(card(true, "甲")), { B: 1, DUMMY0: 1, DUMMY1: 0 });
  assert.equal(countB(card(false)).B, 0);
  assert.equal(countB(card(true, "乙")).B, 0);
}

console.log("ok: ダミー札を含めた貸出枚数");
