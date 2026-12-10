import { createJiti } from "jiti";
const jiti = createJiti("/Users/leiqingdong/Projects/pi-web/lib/i18n/registry.test.mjs");
const dir = "/Users/leiqingdong/Projects/pi-web/lib/i18n/messages/";
const pick = async (file) => {
  const mod = await jiti.import(dir + file);
  const locale = Object.values(mod).find((v) => v && typeof v === "object" && v.messages);
  if (!locale) throw new Error("no locale export in " + file);
  return locale.messages;
};
const en = await pick("en.ts");
const ko = await pick("ko.ts");
const enKeys = Object.keys(en);
const koKeys = Object.keys(ko);
const missing = enKeys.filter((k) => !koKeys.includes(k));
const extra = koKeys.filter((k) => !enKeys.includes(k));
console.log("MISSING " + missing.length + ":");
for (const k of missing) console.log(JSON.stringify(k) + " = " + JSON.stringify(en[k]));
console.log("EXTRA " + extra.length + ":");
for (const k of extra) console.log(JSON.stringify(k) + " = " + JSON.stringify(ko[k]));
