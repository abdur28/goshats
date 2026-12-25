/**
 * Re-encrypts every riders/{uid}/payoutDetails account number from the retired
 * BANK_ENCRYPTION_KEY to BANK_ENCRYPTION_KEY_V2, and fills accountNumberLast4.
 * Dry run unless --apply is passed. Safe to re-run: v2 values are skipped.
 * Never prints account numbers.
 *
 *   npm run build
 *   node --env-file=<file> scripts/rotate-bank-key.js [--apply]
 *
 * The env file needs both keys and FIREBASE_SERVICE_ACCOUNT_KEY.
 */
const { initializeApp, cert } = require("firebase-admin/app");
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY)) });
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { encryptAccountNumber, decryptAccountNumber } = require("../dist/utils");

const apply = process.argv.includes("--apply");

async function main() {
  const db = getFirestore();
  const riders = await db.collection("riders").listDocuments();
  const count = { rotated: 0, alreadyV2: 0, failed: 0 };

  for (const rider of riders) {
    const details = await rider.collection("payoutDetails").get();
    for (const { ref } of details.docs) {
      try {
        const outcome = await db.runTransaction(async (tx) => {
          const stored = (await tx.get(ref)).data()?.accountNumber;
          if (typeof stored === "string" && stored.startsWith("v2:")) return "alreadyV2";

          const plain = decryptAccountNumber(stored);
          if (!/^\d{10}$/.test(plain ?? "")) throw new Error("not a 10-digit number");
          const next = encryptAccountNumber(plain);
          if (decryptAccountNumber(next) !== plain) throw new Error("round trip failed");

          if (apply) {
            tx.update(ref, {
              accountNumber: next,
              accountNumberLast4: plain.slice(-4),
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
          return "rotated";
        });
        count[outcome]++;
      } catch (error) {
        count.failed++;
        console.error(`FAILED ${ref.path}: ${error.message}`);
      }
    }
  }

  console.log(apply ? "Applied:" : "Dry run (nothing written):", count);
  process.exit(count.failed ? 1 : 0);
}

main();
