require('reflect-metadata');
require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const {
  stripBenfekPii,
  calculatePackBudgets,
  evaluatePackBudget,
  evaluateClinicalSafety,
  resolveProviderOrder,
  listConfiguredAiProviders,
  generateClinicalDrafts,
} = require('../src/services/researcher-clinical-engine.service');
const { ResearcherAiService } = require('../src/services/researcher-ai.service');

function createHarness() {
  let seq = 1;
  const enqueuedNotifications = [];
  const state = {
    users: [
      { id: 1, role: 'admin', email: 'admin@hls.ng', firstName: 'Admin', lastName: 'User', researcherType: null, profession: null },
      { id: 2, role: 'researcher', email: 'maker@hls.ng', firstName: 'Tolu', lastName: 'Researcher', researcherType: 'maker', profession: 'Pharmacist' },
      { id: 3, role: 'researcher', email: 'pharm-researcher@hls.ng', firstName: 'Dr. Chioma', lastName: 'Okeke', researcherType: 'checker', profession: 'Pharmacist' },
      { id: 4, role: 'principal', email: 'principal@hls.ng', firstName: 'Principal', lastName: 'User', researcherType: null, profession: 'Pharmacist' },
    ],
    credentials: [
      {
        id: 1,
        userId: 3,
        licenseNumber: 'PCN-2026-9981',
        issuingBody: 'PCN',
        status: 'verified',
        verifiedBy: 1,
        verifiedAt: new Date(),
        expiresAt: new Date(Date.now() + 365 * 86400000),
        notes: 'Verified against PCN register',
      },
    ],
    quizCodes: [
      {
        id: 50,
        code: 'BEN-7788',
        isUsed: true,
        benfekName: 'Adaeze Private Name',
        benfekPhone: '+2348099999999',
        benfekEmail: 'adaeze.private@example.com',
        basicNickname: 'AdaSecret',
        benfekAge: '34',
        benfekGender: 'Female',
        basicWeight: '64kg',
        basicHeight: '165cm',
        allergies: 'None',
        medications: 'None',
        currentConditions: 'Fatigue',
        familyCondition: 'None',
        scares: 'Low energy',
        lifestyleHabits: 'Desk work',
        lifestyleDesires: 'Immunity, Energy',
        lifestylePriority: 'Immunity',
        preferenceDrugForm: 'Capsule',
        preferenceBudget: '10000 - 20000',
      },
    ],
    supplements: [
      {
        id: 101,
        name: 'Vitamin D3 2000 IU',
        description: 'Supports immunity and bone wellness',
        price: 6000,
        stock: 20,
        category: 'Vitamins',
        manufacturer: 'HLS Labs',
        strength: '2000 IU',
        dosageForm: 'Capsule',
        expiryDate: new Date(Date.now() + 365 * 86400000),
        status: 'in_stock',
        tags: { hls_factors: ['Immunity'] },
        clinicalProfile: {
          servingSize: '1 capsule',
          packSize: 60,
          dosageForm: 'Capsule',
          activeIngredients: [{ name: 'Vitamin D', amount: 2000, unit: 'IU' }],
          allergens: [],
          warnings: ['Take with a meal containing fat'],
          contraindications: [],
          targetTags: ['Immunity', 'Energy'],
          labelSource: 'Manufacturer label',
          verifiedStatus: 'verified',
          verifiedAt: new Date(),
        },
      },
      {
        id: 102,
        name: 'Zinc Picolinate 15mg',
        description: 'Immune support trace mineral',
        price: 5500,
        stock: 15,
        category: 'Minerals',
        manufacturer: 'HLS Labs',
        strength: '15 mg',
        dosageForm: 'Capsule',
        expiryDate: new Date(Date.now() + 365 * 86400000),
        status: 'in_stock',
        tags: { hls_factors: ['Immunity'] },
        clinicalProfile: {
          servingSize: '1 capsule',
          packSize: 60,
          dosageForm: 'Capsule',
          activeIngredients: [{ name: 'Zinc', amount: 15, unit: 'mg' }],
          allergens: [],
          warnings: ['Take with food to avoid nausea'],
          contraindications: [],
          targetTags: ['Immunity'],
          labelSource: 'Manufacturer label',
          verifiedStatus: 'verified',
          verifiedAt: new Date(),
        },
      },
    ],
    sessions: [],
    auditEvents: [],
    packs: [],
    packItems: [],
    outsideRequests: [],
  };

  const prisma = {
    $transaction: async (fn) => fn(prisma),
    user: {
      findUnique: async ({ where }) => {
        const user = state.users.find((u) => u.id === where.id);
        if (!user) return null;
        return { ...user, pharmacistCredential: state.credentials.find((c) => c.userId === user.id) || null };
      },
    },
    pharmacistCredential: {
      findUnique: async ({ where }) => state.credentials.find((c) => c.userId === where.userId) || null,
      upsert: async ({ where, create, update }) => {
        const existing = state.credentials.find((c) => c.userId === where.userId);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: seq++, ...create };
        state.credentials.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.credentials.find((c) => c.userId === where.userId);
        Object.assign(row, data);
        return row;
      },
    },
    quizCode: {
      findUnique: async ({ where }) => state.quizCodes.find((q) => q.code === where.code) || null,
    },
    supplement: {
      findMany: async ({ where } = {}) =>
        state.supplements.filter((s) => (!where?.id?.in || where.id.in.includes(s.id))),
      findUnique: async ({ where }) => state.supplements.find((s) => s.id === where.id) || null,
    },
    researcherAiSession: {
      findUnique: async ({ where }) => {
        const row = state.sessions.find((s) => (where.id ? s.id === where.id : s.idempotencyKey === where.idempotencyKey));
        if (!row) return null;
        return {
          ...row,
          approvedBy: state.users.find((u) => u.id === row.approvedById) || null,
          auditEvents: state.auditEvents.filter((e) => e.sessionId === row.id),
        };
      },
      create: async ({ data }) => {
        const row = {
          id: seq++,
          approvedById: null,
          approvedAt: null,
          approvalNotes: null,
          approvalSnapshotHash: null,
          dispatchedById: null,
          dispatchedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.sessions.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = state.sessions.find((s) => s.id === where.id);
        const nextVersion = data.version?.increment ? row.version + data.version.increment : row.version;
        Object.assign(row, { ...data, version: nextVersion, updatedAt: new Date() });
        return row;
      },
    },
    researcherAiAuditEvent: {
      create: async ({ data }) => {
        const row = { id: seq++, createdAt: new Date(), ...data };
        state.auditEvents.push(row);
        return row;
      },
    },
    researcherPack: {
      upsert: async ({ where, create, update }) => {
        const existing = state.packs.find((p) => p.quizCode === where.quizCode_packId.quizCode && p.packId === where.quizCode_packId.packId);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: seq++, ...create };
        state.packs.push(row);
        return row;
      },
    },
    researcherPackItem: {
      deleteMany: async ({ where }) => {
        state.packItems = state.packItems.filter((item) => item.packId !== where.packId);
      },
      create: async ({ data }) => {
        const row = { id: seq++, ...data };
        state.packItems.push(row);
        return row;
      },
    },
    outsideGalleryProductRequest: {
      create: async ({ data }) => {
        const row = { id: seq++, createdAt: new Date(), ...data };
        state.outsideRequests.push(row);
        return row;
      },
    },
  };

  const workflows = {
    enqueue: async (...args) => {
      enqueuedNotifications.push(args);
      return { id: seq++, status: 'pending' };
    },
  };

  const service = new ResearcherAiService(prisma, workflows);
  return { state, service, enqueuedNotifications };
}

test('stripBenfekPii removes identifying PII while retaining clinical and budget inputs', () => {
  const stripped = stripBenfekPii({
    benfekName: 'Adaeze Okafor',
    benfekPhone: '+2348011112222',
    benfekEmail: 'adaeze@example.com',
    basicNickname: 'Ada',
    benfekAge: '34',
    benfekGender: 'Female',
    allergies: 'Shellfish',
    medications: 'Warfarin',
    preferenceBudget: '10000 - 20000',
  });

  const serialized = JSON.stringify(stripped);
  assert.doesNotMatch(serialized, /Adaeze|2348011112222|adaeze@example\.com|Ada/);
  assert.equal(stripped.age, 34);
  assert.deepEqual(stripped.allergies, ['Shellfish']);
  assert.deepEqual(stripped.medications, ['Warfarin']);
  assert.equal(stripped.budgetMinNaira, 10000);
  assert.equal(stripped.budgetMaxNaira, 20000);
});

test('pack pricing multiplies by quantity and enforces Economic / Doctors Choice / Premium Offer bounds', () => {
  const budgets = calculatePackBudgets(10000, 20000);
  assert.deepEqual(budgets.economic, { minKobo: 1000000, maxKobo: 2000000 });
  assert.deepEqual(budgets.doctors_choice, { minKobo: 2000000, maxKobo: 2500000 });
  assert.deepEqual(budgets.premium_offer, { minKobo: 2500000, maxKobo: 3000000 });

  const evalRes = evaluatePackBudget({
    packId: 'economic',
    budgetMinKobo: 1000000,
    budgetMaxKobo: 2000000,
    items: [
      { supplementId: 1, name: 'Test', quantity: 3, unitPriceKobo: 800000, lineTotalKobo: 2400000, dosageForm: null, verifiedStatus: 'verified', doseAmount: '1', doseFrequency: 'Once daily', doseTiming: 'With food', durationDays: 30, dosingNotes: null, rationale: '', evidenceRefs: [] },
    ],
  });
  assert.equal(evalRes.computedTotalKobo, 2400000);
  assert.equal(evalRes.withinBudget, false);
  assert.equal(evalRes.budgetStatus, 'over_budget');
});

test('clinical safety checker flags drug interactions, marine allergies, duplicate ingredients, and UL exceedances', () => {
  const galleryMap = new Map([
    [1, {
      id: 1, name: 'Fish Oil Omega-3', description: 'Marine EPA/DHA', price: 7000, stock: 10, category: 'Fatty Acids', manufacturer: 'Test', strength: '1000mg', dosageForm: 'Softgel', expiryDate: null, status: 'in_stock', tags: null,
      clinicalProfile: { servingSize: '1 softgel', packSize: 60, dosageForm: 'Softgel', activeIngredients: [{ name: 'Vitamin D', amount: 3000, unit: 'IU' }], allergens: ['Fish'], warnings: [], contraindications: [], targetTags: [], labelSource: 'Label', verifiedStatus: 'verified', verifiedAt: new Date() },
    }],
    [2, {
      id: 2, name: 'Vitamin D3 2000 IU', description: 'Vitamin D3', price: 5000, stock: 10, category: 'Vitamins', manufacturer: 'Test', strength: '2000 IU', dosageForm: 'Capsule', expiryDate: null, status: 'in_stock', tags: null,
      clinicalProfile: { servingSize: '1 capsule', packSize: 60, dosageForm: 'Capsule', activeIngredients: [{ name: 'Vitamin D', amount: 2000, unit: 'IU' }], allergens: [], warnings: [], contraindications: [], targetTags: [], labelSource: 'Label', verifiedStatus: 'verified', verifiedAt: new Date() },
    }],
  ]);

  const input = stripBenfekPii({
    benfekAge: '55',
    allergies: 'Fish',
    medications: 'Warfarin 5mg',
    preferenceBudget: '10000 - 20000',
  });

  const { safetyFlags } = evaluateClinicalSafety(input, [{
    packId: 'economic',
    packName: 'Economic',
    rationale: 'Test',
    budgetMinKobo: 1000000,
    budgetMaxKobo: 2000000,
    computedTotalKobo: 1200000,
    withinBudget: true,
    budgetStatus: 'within_budget',
    items: [
      { supplementId: 1, name: 'Fish Oil Omega-3', quantity: 1, unitPriceKobo: 700000, lineTotalKobo: 700000, dosageForm: 'Softgel', verifiedStatus: 'verified', doseAmount: '1 softgel', doseFrequency: 'Once daily', doseTiming: 'With food', durationDays: 30, dosingNotes: null, rationale: '', evidenceRefs: [] },
      { supplementId: 2, name: 'Vitamin D3 2000 IU', quantity: 1, unitPriceKobo: 500000, lineTotalKobo: 500000, dosageForm: 'Capsule', verifiedStatus: 'verified', doseAmount: '1 capsule', doseFrequency: 'Once daily', doseTiming: 'With food', durationDays: 30, dosingNotes: null, rationale: '', evidenceRefs: [] },
    ],
    nutrientTotals: [],
  }], galleryMap);

  const codes = new Set(safetyFlags.map((f) => f.code));
  assert.ok(codes.has('ALLERGEN_CONFLICT'));
  assert.ok(codes.has('WARFARIN_VITK_OMEGA3'));
  assert.ok(codes.has('DUPLICATE_INGREDIENT'));
  assert.ok(codes.has('EXCEEDS_UPPER_LIMIT'));
});

test('approval requires BOTH researcher permission and verified pharmacist credential, and material changes invalidate approval', async () => {
  const { state, service, enqueuedNotifications } = createHarness();

  // Principal cannot generate drafts
  await assert.rejects(service.generateDraftSession(4, 'BEN-7788', 'draft-principal'), { statusCode: 403 });

  // Researcher generates draft — must NOT send notifications or dispatch packs
  const session = await service.generateDraftSession(2, 'BEN-7788', 'draft-1');
  assert.equal(session.status, 'draft');
  assert.equal(enqueuedNotifications.length, 0);
  assert.equal(state.packs.length, 0);

  // Dispatching before approval is strictly blocked
  await assert.rejects(service.dispatchApprovedSession(2, session.id), { statusCode: 409 });

  // Unverified researcher (even with free-text profession="Pharmacist") cannot clinically approve
  await assert.rejects(service.approveSession(2, session.id, 'Looks fine'), { statusCode: 403 });

  // Verified researcher-pharmacist approves
  const approved = await service.approveSession(3, session.id, 'Checked dosing and safety');
  assert.equal(approved.status, 'approved');
  assert.equal(approved.approvalValid, true);
  assert.equal(enqueuedNotifications.length, 0);

  // Material live price change invalidates approval upon dispatch attempt
  state.supplements[0].price = 9500;
  await assert.rejects(service.dispatchApprovedSession(2, session.id), { statusCode: 409 });
  assert.ok(state.auditEvents.some((e) => e.action === 'approval_invalidated'));

  // Re-approve after live change, then separately dispatch
  await service.approveSession(3, session.id, 'Re-approved after price update');
  const dispatched = await service.dispatchApprovedSession(2, session.id);
  assert.equal(dispatched.status, 'dispatched');
  assert.ok(state.packs.length >= 1);
  assert.ok(state.packItems.every((item) => item.doseAmount && item.doseFrequency));
  assert.equal(enqueuedNotifications.length, state.packs.length);
});

test('multi-provider AI uses Gemini when GEMINI_API_KEY is set, fails over to OpenAI/Anthropic, and never leaks keys', async () => {
  const prevEnv = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    RESEARCHER_AI_PROVIDERS: process.env.RESEARCHER_AI_PROVIDERS,
    RESEARCHER_AI_PROVIDER: process.env.RESEARCHER_AI_PROVIDER,
  };
  const originalPost = axios.post;

  try {
    process.env.GEMINI_API_KEY = 'test-gemini-secret-key';
    process.env.OPENAI_API_KEY = 'test-openai-secret-key';
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.RESEARCHER_AI_PROVIDERS;
    delete process.env.RESEARCHER_AI_PROVIDER;

    assert.deepEqual(resolveProviderOrder('auto'), ['gemini', 'openai']);
    const catalog = listConfiguredAiProviders();
    assert.deepEqual(catalog.defaultOrder, ['gemini', 'openai', 'deterministic']);
    assert.doesNotMatch(JSON.stringify(catalog), /test-gemini-secret-key|test-openai-secret-key/);

    const calls = [];
    axios.post = async (url, body, config) => {
      calls.push({ url, body, headers: config.headers });
      if (url.includes('generativelanguage.googleapis.com')) {
        return {
          data: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        packRationales: { economic: 'Gemini clinical draft rationale for immunity.' },
                        itemDosing: { '101': { doseAmount: '1 capsule', doseFrequency: 'Once daily', doseTiming: 'With breakfast', rationale: 'Supports vitamin D intake.' } },
                      }),
                    },
                  ],
                },
              },
            ],
          },
        };
      }
      throw new Error('Unexpected provider call');
    };

    const { state } = createHarness();
    const input = stripBenfekPii(state.quizCodes[0]);
    const geminiDraft = await generateClinicalDrafts(input, state.supplements, 'auto');
    assert.equal(geminiDraft.provider, 'gemini');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers['x-goog-api-key'], 'test-gemini-secret-key');
    assert.ok(!calls[0].url.includes('test-gemini-secret-key'));
    assert.equal(geminiDraft.packs[0].rationale, 'Gemini clinical draft rationale for immunity.');

    // Failover: Gemini throws 429 -> seamlessly fails over to OpenAI
    axios.post = async (url) => {
      if (url.includes('generativelanguage.googleapis.com')) {
        throw new Error('HTTP 429 rate limited');
      }
      return {
        data: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  packRationales: { economic: 'OpenAI failover rationale.' },
                }),
              },
            },
          ],
        },
      };
    };

    const failoverDraft = await generateClinicalDrafts(input, state.supplements, 'auto');
    assert.equal(failoverDraft.provider, 'openai');
    assert.equal(failoverDraft.packs[0].rationale, 'OpenAI failover rationale.');
  } finally {
    axios.post = originalPost;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

const unverified = (id, name, extra = {}) => ({
  id, name, description: '', price: 1000 + id, stock: 10, category: null, manufacturer: null, strength: null,
  dosageForm: 'Tablet', expiryDate: null, status: 'in_stock', tags: null, clinicalProfile: null, ...extra,
});
const adult = {
  age: 34, gender: 'female', weight: '64', height: '165', allergies: [], currentConditions: [], familyConditions: [], scares: [],
  medications: [], lifestyleHabits: [], lifestyleDesires: [], lifestylePriority: null, preferredDrugForm: null, budgetMinNaira: 5000, budgetMaxNaira: 50000,
};
const packOf = (products) => ({
  packId: 'premium_offer', packName: 'Premium Offer', rationale: 'r', budgetMinKobo: null, budgetMaxKobo: null, nutrientTotals: [],
  items: products.map((p) => ({ supplementId: p.id, name: p.name, quantity: 1, unitPriceKobo: 100, doseFrequency: 'Once daily' })),
});
const duplicatesIn = (products) =>
  evaluateClinicalSafety(adult, [packOf(products)], new Map(products.map((p) => [p.id, p]))).safetyFlags.filter((f) => f.code === 'DUPLICATE_INGREDIENT');

test('DEF-0003: the same medicine under different names is flagged even without a verified label', () => {
  const [flag, ...rest] = duplicatesIn([unverified(1, 'Paracetamol'), unverified(2, 'Panadol Extra'), unverified(3, 'PARACETAMOL 500mg')]);
  assert.equal(rest.length, 0);
  assert.equal(flag.severity, 'high');
  assert.equal(flag.packId, 'premium_offer');
  assert.match(flag.message, /"Paracetamol" across 3 items \(Paracetamol, Panadol Extra, PARACETAMOL 500mg\)/);

  assert.equal(duplicatesIn([unverified(1, 'Emzor 500', { description: 'Paracetamol tablets for pain.' }), unverified(2, 'Tylenol')]).length, 1);
  assert.equal(duplicatesIn([unverified(1, 'Vitamin C 1000mg'), unverified(2, 'Ascorbic Acid')])[0].severity, 'moderate');
  assert.equal(duplicatesIn([unverified(1, 'Wellman 30 tablets'), unverified(2, 'Wellman')]).length, 1);
});

test('DEF-0003: different ingredients and warnings in a description are not flagged', () => {
  assert.deepEqual(duplicatesIn([
    unverified(1, 'Paracetamol'), unverified(2, 'Ibuprofen'), unverified(3, 'Vitamin C'), unverified(4, 'Vitamin D3'), unverified(5, 'Multivitamin and Minerals'), unverified(6, 'Vitamin A'),
    unverified(7, 'Herbal Tonic', { description: 'Do not take with paracetamol.' }),
  ]), []);
});

test('DEF-0003: generated drafts never repeat an active ingredient in a pack', async () => {
  const gallery = [unverified(1, 'Paracetamol'), unverified(2, 'Panadol'), unverified(3, 'Paracetamol'), unverified(4, 'Vitamin C'), unverified(5, 'Zinc'), unverified(6, 'Omega-3'), unverified(7, 'Ascorbic Acid')];
  const draft = await generateClinicalDrafts(adult, gallery, 'deterministic');
  for (const pack of draft.packs) {
    assert.ok(pack.items.filter((i) => /paracetamol|panadol/i.test(i.name)).length <= 1, pack.packId);
    assert.ok(pack.items.filter((i) => /vitamin c|ascorbic/i.test(i.name)).length <= 1, pack.packId);
  }
  assert.deepEqual(draft.packs.map((p) => p.items.length), [2, 3, 4]);
  assert.ok(!draft.safetyFlags.some((f) => f.code === 'DUPLICATE_INGREDIENT'));
});
