// 設備CSV（1行目は見出し、電気室・区分・設備名称の3列）を読み取る。
// 取り込みは全件上書きなので、読めない行は捨てずに invalidLines で行番号を返す。
export const parseMccbCsv = (text) => {
  const entries = [];
  const invalidLines = [];

  text.split(/\r?\n/).forEach((line, index) => {
    if (index === 0) return;
    const [room = "", category = "", name = "", ...rest] = line
      .split(",")
      .map((field) => field.trim());
    if (![room, category, name, ...rest].some(Boolean)) return;

    const lineNumber = index + 1;
    // 引用符付きの項目は中のカンマで分かれてしまうため、読まずに知らせる。
    if (!name || rest.some(Boolean) || line.includes('"')) {
      invalidLines.push(lineNumber);
    } else {
      entries.push({ lineNumber, room, category, name });
    }
  });

  return { entries, invalidLines };
};
