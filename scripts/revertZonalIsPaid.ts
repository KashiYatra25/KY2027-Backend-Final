import { prisma } from "@root/prisma.js";
import { PurchaseModel } from "@root/databaseManagers/mongoose/index.js";

async function main() {
  const emails = [
    "shresth.jainnn17@gmail.com",
    "jvrataj@gmail.com",
    "swayamraj3008@gmail.com",
    "shrutitomarr2007@gmail.com",
  ];
  for (const email of emails) {
    const u = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
    });
    if (!u) continue;
    const hasMain = await PurchaseModel.exists({ userId: u.id, status: "VERIFIED" });
    if (!hasMain) {
      await prisma.user.update({ where: { id: u.id }, data: { isPaidUser: false } });
      console.log("Reverted isPaidUser=false for", email);
    } else {
      console.log("Kept isPaidUser=true (has main pass) for", email);
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
