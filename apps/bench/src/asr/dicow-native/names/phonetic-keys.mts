import { readFileSync } from "node:fs";
import { phoneticKey } from "@sondine/core";
const [input = ""] = process.argv.slice(2);
if (!input) throw new Error("usage: WORDS.txt");
for (const w of readFileSync(input, "utf8").split("\n").filter(Boolean))
  console.log(`${w}\t${phoneticKey(w)}`);
