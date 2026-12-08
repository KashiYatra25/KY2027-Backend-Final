import { prisma } from "@root/prisma.js";
import { PurchaseModel, ZonalUserCollegeModel } from "@root/databaseManagers/mongoose/index.js";

async function main() {
  const [users, purchases, zonals] = await Promise.all([
    prisma.user.count(),
    PurchaseModel.countDocuments(),
    ZonalUserCollegeModel.countDocuments(),
  ]);
  console.log({ prismaUsers: users, mongoPurchases: purchases, mongoZonals: zonals });
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
