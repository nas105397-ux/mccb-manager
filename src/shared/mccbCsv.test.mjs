// 設備CSV読み取りの自己チェック。`node src/shared/mccbCsv.test.mjs` で実行する。
import assert from "node:assert/strict";
import { parseMccbCsv } from "./mccbCsv.js";

const HEADER = "電気室,区分,設備名称";

// 空行と空欄だけの行は飛ばし、行番号はファイル上の番号のまま返す。
assert.deepEqual(parseMccbCsv(`${HEADER}\r\n R1 ,C1,設備A\r\n\r\n,,\r\nR2,C2,設備B,,\r\n`), {
  entries: [
    { lineNumber: 2, room: "R1", category: "C1", name: "設備A" },
    { lineNumber: 5, room: "R2", category: "C2", name: "設備B" },
  ],
  invalidLines: [],
});

// 列不足・列過多・引用符・設備名なしは、捨てたり化けさせたりせず行番号で知らせる。
assert.deepEqual(
  parseMccbCsv(`${HEADER}\nR1,C1\nR1,C1,設備A\nR1,C1,"ポンプ,1号"\nR1,C1,"設備B"\nR1,C1,設備C,予備\nR1,C1,`),
  {
    entries: [{ lineNumber: 3, room: "R1", category: "C1", name: "設備A" }],
    invalidLines: [2, 4, 5, 6, 7],
  },
);

console.log("ok: 設備CSVの読み取り");
