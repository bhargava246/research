// Seeds the pilot tenant (Nakoda Iron and Cement) with a starter catalogue. Usage: npm run seed [-- --rates]
// Catalogue details are the SRS "open issues" - edit them from the dashboard (Products page).
import bcrypt from 'bcryptjs';
import { connectDb, disconnectDb } from '../src/db.js';
import { Tenant, User, Product, WaSession, defaultSettings } from '../src/models/index.js';
import { applyRates } from '../src/services/rates.js';

const withRates = process.argv.includes('--rates');
await connectDb();

const email = process.env.SEED_OWNER_EMAIL || 'owner@nakoda.example';
if (await User.exists({ email })) { console.log('Seed owner already exists:', email); await disconnectDb(); process.exit(0); }

const tenant = await Tenant.create({
  name: 'Nakoda Iron and Cement', plan: 'trial', renewalDate: new Date(Date.now() + 30 * 86400_000),
  settings: { ...defaultSettings(), address: 'Jaipur, Rajasthan', contactNumber: '9999900000', ownerNumbers: ['919999900000'] },
});
await User.create({ tenantId: tenant._id, role: 'owner', name: 'Owner', email, phone: '919999900000', passwordHash: await bcrypt.hash(process.env.SEED_OWNER_PASSWORD || 'ChangeMe123!', 11) });
await WaSession.create({ tenantId: tenant._id, status: 'not_linked' });

const cat = [
  ['Cement', 'UltraTech', 'PPC', 'bag', 1, 330], ['Cement', 'UltraTech', 'OPC 53', 'bag', 1, 360],
  ['White Cement', 'Birla White', '1 kg', 'pack', 1, 22], ['White Cement', 'Birla White', '5 kg', 'pack', 1, 105],
  ['Steel', 'Kamdhenu', '8 mm', 'kg', 100, 62], ['Steel', 'Kamdhenu', '10 mm', 'kg', 100, 61], ['Steel', 'Kamdhenu', '12 mm', 'kg', 100, 60], ['Steel', 'Kamdhenu', '16 mm', 'kg', 100, 60],
  ['Putty', 'Birla White', 'WallCare 20 kg', 'bag', 1, 780], ['Dr. Fixit', 'Dr. Fixit', 'Pidiproof LW+ 1 L', 'pack', 1, 190],
  ['Binding Wire', 'Binding Wire', '', 'kg', 10, 78],
];
let code = 1;
const prods = await Product.insertMany(cat.map(([category, brand, variant, unit, minQty], i) => ({ tenantId: tenant._id, code: code++, category, brand, item: '', variant, unit, minQty, sortOrder: i })));
await Tenant.updateOne({ _id: tenant._id }, { $set: { productSeq: prods.length } });
if (withRates) await applyRates(tenant, prods.map((p, i) => ({ productId: p._id, rate: cat[i][5] })), { by: 'seed', source: 'seed' });

console.log(`Seeded tenant "${tenant.name}". Login: ${email} / ${process.env.SEED_OWNER_PASSWORD || 'ChangeMe123!'}${withRates ? ' (sample rates set - illustrative only)' : ' (no rates yet - set them on the Rates page)'}`);
await disconnectDb();
