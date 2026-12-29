import { createHash } from 'crypto';
import axios from 'axios';
import { logWarning } from '../utilities/safe-logger.utility';
import { identifyIngredients, IngredientIdentity } from './clinical-ingredient-identity';

export type PackTierId = 'economic' | 'doctors_choice' | 'premium_offer';

export interface ActiveIngredientSpec {
  name: string;
  amount: number;
  unit: string;
  dailyValuePercent?: number | null;
}

export interface GalleryProductInput {
  id: number;
  name: string;
  description: string;
  price: number;
  stock: number;
  category: string | null;
  manufacturer: string | null;
  strength: string | null;
  dosageForm: string | null;
  expiryDate: Date | null;
  status: string;
  tags: Record<string, string[]> | null;
  clinicalProfile: {
    servingSize: string | null;
    packSize: number | null;
    dosageForm: string | null;
    activeIngredients: ActiveIngredientSpec[];
    allergens: string[];
    warnings: string[];
    contraindications: string[];
    targetTags: string[];
    labelSource: string | null;
    verifiedStatus: string;
    verifiedAt: Date | null;
  } | null;
}

export interface PiiStrippedBenfekInput {
  age: number | null;
  gender: string | null;
  weight: string | null;
  height: string | null;
  allergies: string[];
  currentConditions: string[];
  familyConditions: string[];
  scares: string[];
  medications: string[];
  lifestyleHabits: string[];
  lifestyleDesires: string[];
  lifestylePriority: string | null;
  preferredDrugForm: string | null;
  budgetMinNaira: number | null;
  budgetMaxNaira: number | null;
}

export interface ClinicalReference {
  id: string;
  title: string;
  source: string;
  url: string;
}

export interface SafetyFlag {
  severity: 'high' | 'moderate' | 'info';
  code: string;
  packId?: PackTierId;
  supplementId?: number;
  message: string;
  referenceId?: string;
}

export interface DraftPackItem {
  supplementId: number;
  name: string;
  quantity: number;
  unitPriceKobo: number;
  lineTotalKobo: number;
  dosageForm: string | null;
  verifiedStatus: string;
  doseAmount: string;
  doseFrequency: string;
  doseTiming: string;
  durationDays: number;
  dosingNotes: string | null;
  rationale: string;
  evidenceRefs: ClinicalReference[];
}

export interface DraftPackProposal {
  packId: PackTierId;
  packName: string;
  rationale: string;
  budgetMinKobo: number | null;
  budgetMaxKobo: number | null;
  computedTotalKobo: number;
  withinBudget: boolean;
  budgetStatus: 'within_budget' | 'below_budget' | 'over_budget' | 'no_budget_set';
  budgetOverrideReason?: string | null;
  items: DraftPackItem[];
  nutrientTotals: Array<{ ingredient: string; totalDailyAmount: number; unit: string; upperLimit: number | null; exceedsUl: boolean }>;
}

export interface OutsideGallerySuggestion {
  productName: string;
  activeIngredient: string;
  suggestedDose: string;
  rationale: string;
  estimatedPriceNaira: number | null;
  evidenceRefs: ClinicalReference[];
}

export const VERIFIED_CLINICAL_REFERENCES: Record<string, ClinicalReference> = {
  NIH_ODS_VITD: {
    id: 'NIH_ODS_VITD',
    title: 'Vitamin D Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/VitaminD-HealthProfessional/',
  },
  NIH_ODS_VITC: {
    id: 'NIH_ODS_VITC',
    title: 'Vitamin C Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/VitaminC-HealthProfessional/',
  },
  NIH_ODS_ZINC: {
    id: 'NIH_ODS_ZINC',
    title: 'Zinc Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Zinc-HealthProfessional/',
  },
  NIH_ODS_IRON: {
    id: 'NIH_ODS_IRON',
    title: 'Iron Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Iron-HealthProfessional/',
  },
  NIH_ODS_MAGNESIUM: {
    id: 'NIH_ODS_MAGNESIUM',
    title: 'Magnesium Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Magnesium-HealthProfessional/',
  },
  NIH_ODS_OMEGA3: {
    id: 'NIH_ODS_OMEGA3',
    title: 'Omega-3 Fatty Acids Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Omega3FattyAcids-HealthProfessional/',
  },
  NIH_ODS_B12: {
    id: 'NIH_ODS_B12',
    title: 'Vitamin B12 Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/VitaminB12-HealthProfessional/',
  },
  NIH_ODS_CALCIUM: {
    id: 'NIH_ODS_CALCIUM',
    title: 'Calcium Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Calcium-HealthProfessional/',
  },
  NIH_ODS_VITA: {
    id: 'NIH_ODS_VITA',
    title: 'Vitamin A and Carotenoids Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/VitaminA-HealthProfessional/',
  },
  NIH_ODS_FOLATE: {
    id: 'NIH_ODS_FOLATE',
    title: 'Folate Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Folate-HealthProfessional/',
  },
  NIH_ODS_SELENIUM: {
    id: 'NIH_ODS_SELENIUM',
    title: 'Selenium Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Selenium-HealthProfessional/',
  },
  NIH_ODS_PROBIOTICS: {
    id: 'NIH_ODS_PROBIOTICS',
    title: 'Probiotics Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/Probiotics-HealthProfessional/',
  },
  NIH_ODS_MULTIVITAMIN: {
    id: 'NIH_ODS_MULTIVITAMIN',
    title: 'Multivitamin/mineral Supplements Fact Sheet for Health Professionals',
    source: 'NIH Office of Dietary Supplements',
    url: 'https://ods.od.nih.gov/factsheets/MVMS-HealthProfessional/',
  },
};

// Adult Tolerable Upper Intake Levels (UL) in canonical units
const ADULT_UPPER_LIMITS: Array<{ match: RegExp; canonicalName: string; ulAmount: number; unit: string; referenceId: string }> = [
  { match: /vitamin\s*a|retinol/i, canonicalName: 'Vitamin A', ulAmount: 3000, unit: 'mcg', referenceId: 'NIH_ODS_VITA' },
  { match: /vitamin\s*d|cholecalciferol/i, canonicalName: 'Vitamin D', ulAmount: 4000, unit: 'IU', referenceId: 'NIH_ODS_VITD' },
  { match: /vitamin\s*c|ascorbic/i, canonicalName: 'Vitamin C', ulAmount: 2000, unit: 'mg', referenceId: 'NIH_ODS_VITC' },
  { match: /vitamin\s*b6|pyridoxine/i, canonicalName: 'Vitamin B6', ulAmount: 100, unit: 'mg', referenceId: 'NIH_ODS_MULTIVITAMIN' },
  { match: /\biron\b|ferrous|ferric/i, canonicalName: 'Iron', ulAmount: 45, unit: 'mg', referenceId: 'NIH_ODS_IRON' },
  { match: /\bzinc\b/i, canonicalName: 'Zinc', ulAmount: 40, unit: 'mg', referenceId: 'NIH_ODS_ZINC' },
  { match: /\bselenium\b/i, canonicalName: 'Selenium', ulAmount: 400, unit: 'mcg', referenceId: 'NIH_ODS_SELENIUM' },
  { match: /\bcalcium\b/i, canonicalName: 'Calcium', ulAmount: 2500, unit: 'mg', referenceId: 'NIH_ODS_CALCIUM' },
  { match: /\bmagnesium\b/i, canonicalName: 'Magnesium (supplemental)', ulAmount: 350, unit: 'mg', referenceId: 'NIH_ODS_MAGNESIUM' },
  { match: /folate|folic\s*acid/i, canonicalName: 'Folate', ulAmount: 1000, unit: 'mcg', referenceId: 'NIH_ODS_FOLATE' },
];

interface InteractionRule {
  id: string;
  drugPattern: RegExp;
  supplementPattern: RegExp;
  severity: 'high' | 'moderate';
  message: string;
  referenceId: string;
}

const INTERACTION_RULES: InteractionRule[] = [
  {
    id: 'WARFARIN_VITK_OMEGA3',
    drugPattern: /warfarin|anticoagulant|apixaban|rivaroxaban|clopidogrel|aspirin/i,
    supplementPattern: /vitamin\s*k|omega[\s-]*3|fish\s*oil|ginkgo|garlic|vitamin\s*e/i,
    severity: 'high',
    message: 'Potential bleeding/anticoagulation interaction with anticoagulant or antiplatelet therapy; verify dose and INR monitoring.',
    referenceId: 'NIH_ODS_OMEGA3',
  },
  {
    id: 'THYROID_ANTIBIOTIC_MINERALS',
    drugPattern: /levothyroxine|thyroxine|ciprofloxacin|levofloxacin|doxycycline|tetracycline/i,
    supplementPattern: /\bcalcium\b|\biron\b|\bmagnesium\b|\bzinc\b/i,
    severity: 'moderate',
    message: 'Polyvalent minerals (calcium, iron, magnesium, zinc) can reduce medication absorption; separate doses by at least 2–4 hours.',
    referenceId: 'NIH_ODS_IRON',
  },
  {
    id: 'BP_MEDS_POTASSIUM',
    drugPattern: /lisinopril|enalapril|ramipril|losartan|valsartan|spironolactone|ace\s*inhibitor|arb/i,
    supplementPattern: /\bpotassium\b/i,
    severity: 'high',
    message: 'Supplemental potassium combined with ACE inhibitors, ARBs, or potassium-sparing diuretics increases hyperkalemia risk.',
    referenceId: 'NIH_ODS_MULTIVITAMIN',
  },
  {
    id: 'DIABETES_GLYCEMIC',
    drugPattern: /metformin|insulin|glibenclamide|glimepiride|gliclazide/i,
    supplementPattern: /berberine|chromium|alpha[\s-]*lipoic|cinnamon/i,
    severity: 'moderate',
    message: 'May potentiate blood glucose lowering alongside antidiabetic therapy; monitor glycemic response.',
    referenceId: 'NIH_ODS_B12',
  },
  {
    id: 'SSRI_SEROTONERGIC',
    drugPattern: /fluoxetine|sertraline|citalopram|escitalopram|paroxetine|venlafaxine|ssri/i,
    supplementPattern: /st\.?\s*john|5-htp|tryptophan/i,
    severity: 'high',
    message: 'Avoid combining serotonergic herbal/amino supplements with SSRIs/SNRIs due to serotonin syndrome risk.',
    referenceId: 'NIH_ODS_MULTIVITAMIN',
  },
];

function splitHealthList(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /^none$/i.test(trimmed) || /^n\/?a$/i.test(trimmed)) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      // Not JSON; split by commas/semicolons
    }
    return trimmed.split(/[;,]+/).map((part) => part.trim()).filter(Boolean);
  }
  return [];
}

function parseBudgetRange(raw: unknown): { minNaira: number | null; maxNaira: number | null } {
  if (raw === null || raw === undefined) return { minNaira: null, maxNaira: null };
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return { minNaira: Math.round(raw * 0.6), maxNaira: Math.round(raw) };
  }
  const text = String(raw).replace(/[,₦NGN\s]/gi, '');
  const rangeMatch = text.match(/^(\d+(?:\.\d+)?)[-–to]+(\d+(?:\.\d+)?)$/i);
  if (rangeMatch) {
    const low = Math.round(Number(rangeMatch[1]));
    const high = Math.round(Number(rangeMatch[2]));
    return { minNaira: Math.min(low, high), maxNaira: Math.max(low, high) };
  }
  const single = Number(text);
  if (Number.isFinite(single) && single > 0) {
    return { minNaira: Math.round(single * 0.6), maxNaira: Math.round(single) };
  }
  return { minNaira: null, maxNaira: null };
}

export function stripBenfekPii(quizCode: Record<string, unknown>): PiiStrippedBenfekInput {
  const ageVal = quizCode.benfekAge !== null && quizCode.benfekAge !== undefined && quizCode.benfekAge !== ''
    ? Number(quizCode.benfekAge)
    : null;
  const budget = parseBudgetRange(quizCode.preferenceBudget);

  // Explicitly exclude benfekName, benfekPhone, benfekEmail, basicNickname, address, userId.
  return {
    age: Number.isFinite(ageVal) && (ageVal as number) > 0 ? Math.round(ageVal as number) : null,
    gender: quizCode.benfekGender ? String(quizCode.benfekGender).trim() : null,
    weight: quizCode.basicWeight ? String(quizCode.basicWeight).trim() : null,
    height: quizCode.basicHeight ? String(quizCode.basicHeight).trim() : null,
    allergies: splitHealthList(quizCode.allergies),
    currentConditions: splitHealthList(quizCode.currentConditions ?? (quizCode.hasCurrentCondition ? 'Reported active condition (unspecified)' : null)),
    familyConditions: splitHealthList(quizCode.familyCondition),
    scares: splitHealthList(quizCode.scares),
    medications: splitHealthList(quizCode.medications),
    lifestyleHabits: splitHealthList(quizCode.lifestyleHabits),
    lifestyleDesires: splitHealthList(quizCode.lifestyleDesires),
    lifestylePriority: quizCode.lifestylePriority ? String(quizCode.lifestylePriority).trim() : null,
    preferredDrugForm: quizCode.preferenceDrugForm ? String(quizCode.preferenceDrugForm).trim() : null,
    budgetMinNaira: budget.minNaira,
    budgetMaxNaira: budget.maxNaira,
  };
}

export function calculatePackBudgets(minNaira: number | null, maxNaira: number | null) {
  if (!maxNaira || maxNaira <= 0) {
    return {
      economic: { minKobo: null, maxKobo: null },
      doctors_choice: { minKobo: null, maxKobo: null },
      premium_offer: { minKobo: null, maxKobo: null },
    };
  }
  const lowKobo = Math.max(0, Math.round((minNaira ?? 0) * 100));
  const upperKobo = Math.round(maxNaira * 100);
  const doctorsMaxKobo = Math.round(upperKobo * 1.25);
  const premiumMaxKobo = Math.round(upperKobo * 1.5);
  return {
    economic: { minKobo: lowKobo, maxKobo: upperKobo },
    doctors_choice: { minKobo: upperKobo, maxKobo: doctorsMaxKobo },
    premium_offer: { minKobo: doctorsMaxKobo, maxKobo: premiumMaxKobo },
  };
}

export function evaluatePackBudget(
  pack: Pick<DraftPackProposal, 'packId' | 'budgetMinKobo' | 'budgetMaxKobo' | 'items'>,
): { computedTotalKobo: number; withinBudget: boolean; budgetStatus: DraftPackProposal['budgetStatus'] } {
  const computedTotalKobo = pack.items.reduce((sum, item) => sum + item.unitPriceKobo * Math.max(1, item.quantity), 0);
  if (pack.budgetMaxKobo === null || pack.budgetMaxKobo <= 0) {
    return { computedTotalKobo, withinBudget: true, budgetStatus: 'no_budget_set' };
  }
  if (computedTotalKobo > pack.budgetMaxKobo) {
    return { computedTotalKobo, withinBudget: false, budgetStatus: 'over_budget' };
  }
  if (pack.budgetMinKobo !== null && computedTotalKobo < pack.budgetMinKobo) {
    return { computedTotalKobo, withinBudget: true, budgetStatus: 'below_budget' };
  }
  return { computedTotalKobo, withinBudget: true, budgetStatus: 'within_budget' };
}

function referencesForProduct(name: string, ingredients: ActiveIngredientSpec[]): ClinicalReference[] {
  const corpus = `${name} ${ingredients.map((i) => i.name).join(' ')}`;
  const refs: ClinicalReference[] = [];
  if (/vitamin\s*d/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_VITD);
  if (/vitamin\s*c|ascorbic/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_VITC);
  if (/\bzinc\b/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_ZINC);
  if (/\biron\b|ferrous/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_IRON);
  if (/\bmagnesium\b/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_MAGNESIUM);
  if (/omega[\s-]*3|fish\s*oil/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_OMEGA3);
  if (/b12|cobalamin|b[\s-]*complex/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_B12);
  if (/\bcalcium\b/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_CALCIUM);
  if (/vitamin\s*a|retinol/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_VITA);
  if (/folate|folic/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_FOLATE);
  if (/selenium/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_SELENIUM);
  if (/probiotic/i.test(corpus)) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_PROBIOTICS);
  if (!refs.length) refs.push(VERIFIED_CLINICAL_REFERENCES.NIH_ODS_MULTIVITAMIN);
  return refs;
}

function parseDailyMultiplier(frequency: string): number {
  const lower = frequency.toLowerCase();
  if (/three|3\s*times|tid/i.test(lower)) return 3;
  if (/twice|2\s*times|bid/i.test(lower)) return 2;
  if (/every\s*other|alternate/i.test(lower)) return 0.5;
  if (/weekly/i.test(lower)) return 1 / 7;
  return 1;
}

export function detectMissingInformation(input: PiiStrippedBenfekInput): string[] {
  const questions: string[] = [];
  if (!input.age) questions.push('Confirm Benfek age in years before finalizing daily dosing and upper-limit checks.');
  if (input.age !== null && input.age < 18) {
    questions.push('Benfek is under 18: pediatric supplement regimens require direct pharmacist/clinician verification.');
  }
  if (!input.budgetMaxNaira) questions.push('Confirm monthly budget range so Economic, Doctor’s Choice, and Premium Offer tiers can be bounded.');
  if (!input.medications.length) questions.push('Confirm whether the Benfek is currently taking any prescription or OTC medicines (none recorded).');
  if (!input.allergies.length) questions.push('Confirm whether the Benfek has any food, marine/shellfish, soy, or excipient allergies (none recorded).');
  const combinedConditions = [...input.currentConditions, ...input.scares].join(' ');
  if (/pregnan|breastfeed|lactat/i.test(combinedConditions)) {
    questions.push('Pregnancy or lactation reported: confirm trimester/nursing status and obstetric clinician clearance before approval.');
  }
  return questions;
}

export function evaluateClinicalSafety(
  input: PiiStrippedBenfekInput,
  packs: DraftPackProposal[],
  galleryMap: Map<number, GalleryProductInput>,
): { packs: DraftPackProposal[]; safetyFlags: SafetyFlag[]; missingInfoQuestions: string[] } {
  const safetyFlags: SafetyFlag[] = [];
  const missingInfoQuestions = detectMissingInformation(input);
  const medCorpus = input.medications.join(' ');
  const allergyCorpus = input.allergies.join(' ').toLowerCase();
  const conditionCorpus = [...input.currentConditions, ...input.scares, ...input.familyConditions].join(' ');
  const now = Date.now();
  const ninetyDaysMs = 90 * 86400000;

  if (input.age !== null && input.age < 18) {
    safetyFlags.push({
      severity: 'high',
      code: 'PEDIATRIC_ESCALATION',
      message: `Benfek age (${input.age}) is below adult threshold (18). Adult ULs do not apply; pharmacist clinical review is mandatory.`,
    });
  }

  if (/pregnan|breastfeed|lactat/i.test(conditionCorpus)) {
    safetyFlags.push({
      severity: 'high',
      code: 'PREGNANCY_LACTATION_REVIEW',
      message: 'Pregnancy or lactation indicated: verify prenatal formulation safety and avoid high-dose retinol or unverified herbals.',
      referenceId: 'NIH_ODS_VITA',
    });
  }

  const evaluatedPacks = packs.map((pack) => {
    const ingredientAccumulator = new Map<string, { total: number; unit: string; referenceId?: string }>();
    const ingredientItems = new Map<string, { identity: IngredientIdentity; names: string[] }>();
    const normalizedItems = pack.items.map((item) => {
      const product = galleryMap.get(item.supplementId);
      const unitPriceKobo = product ? Math.round(product.price * 100) : item.unitPriceKobo;
      const quantity = Math.max(1, item.quantity);
      const profile = product?.clinicalProfile || null;
      const verifiedStatus = profile?.verifiedStatus || 'unverified';
      const productCorpus = [
        item.name,
        product?.description || '',
        product?.category || '',
        ...(profile?.activeIngredients.map((i) => i.name) || []),
      ].join(' ');

      if (!product) {
        safetyFlags.push({
          severity: 'high',
          code: 'PRODUCT_NOT_IN_GALLERY',
          packId: pack.packId,
          supplementId: item.supplementId,
          message: `Product "${item.name}" is not in the live supplement gallery and cannot be dispatched without verification.`,
        });
      } else {
        if (verifiedStatus !== 'verified') {
          safetyFlags.push({
            severity: 'info',
            code: 'UNVERIFIED_CLINICAL_LABEL',
            packId: pack.packId,
            supplementId: product.id,
            message: `"${product.name}" does not have a pharmacist-verified ingredient/serving label profile yet.`,
          });
        }
        if (product.stock <= 0 || product.status.toLowerCase() === 'inactive') {
          safetyFlags.push({
            severity: 'high',
            code: 'PRODUCT_UNAVAILABLE',
            packId: pack.packId,
            supplementId: product.id,
            message: `"${product.name}" is currently out of stock or inactive.`,
          });
        }
        if (product.expiryDate) {
          const expMs = new Date(product.expiryDate).getTime();
          if (expMs <= now) {
            safetyFlags.push({
              severity: 'high',
              code: 'PRODUCT_EXPIRED',
              packId: pack.packId,
              supplementId: product.id,
              message: `"${product.name}" is expired (${new Date(product.expiryDate).toISOString().slice(0, 10)}) and must be replaced.`,
            });
          } else if (expMs - now < ninetyDaysMs) {
            safetyFlags.push({
              severity: 'moderate',
              code: 'PRODUCT_NEAR_EXPIRY',
              packId: pack.packId,
              supplementId: product.id,
              message: `"${product.name}" expires within 90 days (${new Date(product.expiryDate).toISOString().slice(0, 10)}).`,
            });
          }
        }
      }

      // Allergen screening
      if (allergyCorpus) {
        const productAllergens = profile?.allergens || [];
        for (const allergen of productAllergens) {
          if (allergyCorpus.includes(allergen.toLowerCase())) {
            safetyFlags.push({
              severity: 'high',
              code: 'ALLERGEN_CONFLICT',
              packId: pack.packId,
              supplementId: item.supplementId,
              message: `Allergen conflict: "${item.name}" lists allergen "${allergen}", which matches Benfek allergies.`,
            });
          }
        }
        if (/fish|shellfish|seafood|marine/i.test(allergyCorpus) && /fish\s*oil|omega[\s-]*3|krill|cod\s*liver/i.test(productCorpus)) {
          safetyFlags.push({
            severity: 'high',
            code: 'ALLERGEN_MARINE_OMEGA3',
            packId: pack.packId,
            supplementId: item.supplementId,
            message: `Marine/fish allergy reported: replace fish-derived "${item.name}" with an algae-based alternative.`,
            referenceId: 'NIH_ODS_OMEGA3',
          });
        }
      }

      // Drug-supplement interactions
      if (medCorpus) {
        for (const rule of INTERACTION_RULES) {
          if (rule.drugPattern.test(medCorpus) && rule.supplementPattern.test(productCorpus)) {
            safetyFlags.push({
              severity: rule.severity,
              code: rule.id,
              packId: pack.packId,
              supplementId: item.supplementId,
              message: `${item.name}: ${rule.message}`,
              referenceId: rule.referenceId,
            });
          }
        }
      }

      // Condition contraindications
      if (/renal|kidney/i.test(conditionCorpus) && /\bmagnesium\b|\bpotassium\b|vitamin\s*c/i.test(productCorpus)) {
        safetyFlags.push({
          severity: 'high',
          code: 'RENAL_CAUTION',
          packId: pack.packId,
          supplementId: item.supplementId,
          message: `Renal condition noted: "${item.name}" requires pharmacist dose check for renal clearance/oxalate risk.`,
          referenceId: 'NIH_ODS_MAGNESIUM',
        });
      }
      if (/ulcer|gerd|gastritis/i.test(conditionCorpus) && /\biron\b|ascorbic|vitamin\s*c/i.test(productCorpus)) {
        safetyFlags.push({
          severity: 'moderate',
          code: 'GI_TOLERANCE_CAUTION',
          packId: pack.packId,
          supplementId: item.supplementId,
          message: `GI sensitivity/ulcer noted: administer "${item.name}" with food or switch to buffered/gentle formulation.`,
          referenceId: 'NIH_ODS_IRON',
        });
      }

      // Duplicate check: also covers products without a verified label, by name and brand
      for (const identity of identifyIngredients({ name: product?.name || item.name, description: product?.description, clinicalProfile: profile })) {
        const entry = ingredientItems.get(identity.key);
        if (entry) entry.names.push(item.name);
        else ingredientItems.set(identity.key, { identity, names: [item.name] });
      }

      // Accumulate active ingredients for UL checks
      const dailyMultiplier = parseDailyMultiplier(item.doseFrequency);
      for (const ing of profile?.activeIngredients || []) {
        const key = `${ing.name.trim().toLowerCase()}|${ing.unit.trim().toLowerCase()}`;
        const existing = ingredientAccumulator.get(key);
        const dailyAmount = Number(ing.amount || 0) * dailyMultiplier;
        if (existing) {
          existing.total += dailyAmount;
        } else {
          ingredientAccumulator.set(key, { total: dailyAmount, unit: ing.unit });
        }
      }

      return {
        ...item,
        unitPriceKobo,
        lineTotalKobo: unitPriceKobo * quantity,
        verifiedStatus,
      };
    });

    const nutrientTotals: DraftPackProposal['nutrientTotals'] = [];
    for (const [key, acc] of ingredientAccumulator.entries()) {
      const [rawName] = key.split('|');
      const ulSpec = ADULT_UPPER_LIMITS.find((rule) => rule.match.test(rawName) && rule.unit.toLowerCase() === acc.unit.toLowerCase());
      const exceedsUl = Boolean(ulSpec && acc.total > ulSpec.ulAmount);
      nutrientTotals.push({
        ingredient: ulSpec?.canonicalName || rawName,
        totalDailyAmount: Math.round(acc.total * 100) / 100,
        unit: acc.unit,
        upperLimit: ulSpec?.ulAmount ?? null,
        exceedsUl,
      });
      if (exceedsUl && ulSpec) {
        safetyFlags.push({
          severity: 'high',
          code: 'EXCEEDS_UPPER_LIMIT',
          packId: pack.packId,
          message: `${pack.packName} daily ${ulSpec.canonicalName} (${Math.round(acc.total)} ${ulSpec.unit}) exceeds adult UL (${ulSpec.ulAmount} ${ulSpec.unit}).`,
          referenceId: ulSpec.referenceId,
        });
      }
    }

    for (const { identity, names } of ingredientItems.values()) {
      if (names.length < 2) continue;
      const isMedicine = identity.kind === 'medicine';
      safetyFlags.push({
        severity: isMedicine ? 'high' : 'moderate',
        code: 'DUPLICATE_INGREDIENT',
        packId: pack.packId,
        message: `${pack.packName} contains duplicate active ingredient "${identity.label}" across ${names.length} items (${names.join(', ')}).${isMedicine ? ' Taking them together risks an overdose: keep only one.' : ''}`,
        referenceId: ADULT_UPPER_LIMITS.find((rule) => rule.match.test(identity.label))?.referenceId,
      });
    }

    const budgetEval = evaluatePackBudget({ ...pack, items: normalizedItems });
    if (!budgetEval.withinBudget && !pack.budgetOverrideReason?.trim()) {
      safetyFlags.push({
        severity: 'moderate',
        code: 'OVER_BUDGET',
        packId: pack.packId,
        message: `${pack.packName} total exceeds the tier ceiling; adjust items/quantities or record a clinical override reason.`,
      });
    }

    if (budgetEval.budgetStatus === 'below_budget') {
      const naira = (kobo: number) => `₦${Math.round(kobo / 100).toLocaleString('en-NG')}`;
      safetyFlags.push({
        severity: 'info',
        code: 'BELOW_BUDGET',
        packId: pack.packId,
        message: `${pack.packName} total (${naira(budgetEval.computedTotalKobo)}) is ${naira(pack.budgetMinKobo! - budgetEval.computedTotalKobo)} below its ${naira(pack.budgetMinKobo!)} minimum. No equally relevant in-stock product closed the gap, or the pack was edited; add or change an item only if clinically useful.`,
      });
    }

    return {
      ...pack,
      items: normalizedItems,
      computedTotalKobo: budgetEval.computedTotalKobo,
      withinBudget: budgetEval.withinBudget,
      budgetStatus: budgetEval.budgetStatus,
      nutrientTotals,
    };
  });

  return { packs: evaluatedPacks, safetyFlags, missingInfoQuestions };
}

export function computeApprovalSnapshotHash(
  packs: DraftPackProposal[],
  galleryMap: Map<number, GalleryProductInput>,
): string {
  const canonical = packs.map((pack) => ({
    packId: pack.packId,
    budgetOverrideReason: pack.budgetOverrideReason || null,
    items: pack.items.map((item) => {
      const live = galleryMap.get(item.supplementId);
      return {
        supplementId: item.supplementId,
        quantity: item.quantity,
        doseAmount: item.doseAmount,
        doseFrequency: item.doseFrequency,
        doseTiming: item.doseTiming,
        durationDays: item.durationDays,
        livePriceKobo: live ? Math.round(live.price * 100) : item.unitPriceKobo,
        liveStockAvailable: live ? live.stock > 0 && live.status.toLowerCase() !== 'inactive' : false,
        liveVerifiedStatus: live?.clinicalProfile?.verifiedStatus || 'unverified',
        liveExpiry: live?.expiryDate ? new Date(live.expiryDate).toISOString().slice(0, 10) : null,
      };
    }),
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function scoreProductForBenfek(product: GalleryProductInput, input: PiiStrippedBenfekInput): { score: number; matchedGoals: string[] } {
  const matchedGoals: string[] = [];
  let score = 0;

  if (product.clinicalProfile?.verifiedStatus === 'verified') score += 25;
  if (product.stock > 0) score += 10;

  const preferredForm = input.preferredDrugForm?.toLowerCase();
  const productForm = (product.clinicalProfile?.dosageForm || product.dosageForm || '').toLowerCase();
  if (preferredForm && productForm && productForm.includes(preferredForm)) {
    score += 15;
    matchedGoals.push(`matches preferred ${productForm} form`);
  }

  const productText = [
    product.name,
    product.description,
    product.category || '',
    ...(product.clinicalProfile?.targetTags || []),
    ...Object.values(product.tags || {}).flat(),
  ].join(' ').toLowerCase();

  const goals = [
    ...input.lifestyleDesires,
    ...(input.lifestylePriority ? [input.lifestylePriority] : []),
    ...input.scares,
    ...input.currentConditions,
  ];

  for (const goal of goals) {
    const tokens = goal.toLowerCase().split(/\s+/).filter((t) => t.length > 3);
    if (tokens.some((token) => productText.includes(token))) {
      score += 18;
      matchedGoals.push(goal);
    }
  }

  // Filter out direct allergen matches during scoring
  const allergyText = input.allergies.join(' ').toLowerCase();
  if (allergyText) {
    const allergens = product.clinicalProfile?.allergens || [];
    if (allergens.some((a) => allergyText.includes(a.toLowerCase()))) score -= 100;
    if (/fish|shellfish|marine/i.test(allergyText) && /fish\s*oil|omega[\s-]*3|krill/i.test(productText)) score -= 100;
  }

  return { score, matchedGoals: Array.from(new Set(matchedGoals)) };
}

function buildDeterministicDraftPacks(
  input: PiiStrippedBenfekInput,
  gallery: GalleryProductInput[],
): { packs: DraftPackProposal[]; outsideGallerySuggestions: OutsideGallerySuggestion[] } {
  const budgets = calculatePackBudgets(input.budgetMinNaira, input.budgetMaxNaira);
  const eligible = gallery
    .filter((item) => item.stock > 0 && item.price > 0 && item.status.toLowerCase() !== 'inactive')
    .filter((item) => !item.expiryDate || new Date(item.expiryDate).getTime() > Date.now())
    .map((product) => ({
      product,
      priceKobo: Math.round(product.price * 100),
      ingredientKeys: identifyIngredients(product).map((identity) => identity.key),
      ...scoreProductForBenfek(product, input),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.product.price - b.product.price);

  type Candidate = (typeof eligible)[number];
  const totalKobo = (entries: Candidate[]) => entries.reduce((sum, entry) => sum + entry.priceKobo, 0);

  /**
   * Equal scores are picked cheapest first, which can leave a pack below its range. Swap in dearer products
   * that are at least as relevant; if that cannot reach the minimum, keep the original picks.
   */
  const raiseToMinimum = (picks: Candidate[], minKobo: number, maxKobo: number): Candidate[] => {
    let current = picks;
    while (totalKobo(current) < minKobo) {
      let best: Candidate[] | null = null;
      for (let index = 0; index < current.length; index++) {
        const others = current.filter((_, i) => i !== index);
        const usedKeys = new Set(others.flatMap((entry) => entry.ingredientKeys));
        for (const candidate of eligible) {
          if (candidate.score < current[index].score || candidate.priceKobo <= current[index].priceKobo) continue;
          if (current.includes(candidate) || candidate.ingredientKeys.some((key) => usedKeys.has(key))) continue;
          const next = current.map((entry, i) => (i === index ? candidate : entry));
          const nextTotal = totalKobo(next);
          if (nextTotal > maxKobo) continue;
          const bestTotal = best ? totalKobo(best) : 0;
          // Prefer the smallest total that reaches the minimum, otherwise the largest step towards it
          const better = bestTotal >= minKobo ? nextTotal >= minKobo && nextTotal < bestTotal : nextTotal > bestTotal;
          if (better) best = next;
        }
      }
      if (!best) return picks;
      current = best;
    }
    return current;
  };

  const buildTier = (packId: PackTierId, packName: string, targetCount: number): DraftPackProposal => {
    const tierBudget = budgets[packId];
    let chosen: Candidate[] = [];
    const pickedIngredients = new Set<string>();
    let runningKobo = 0;

    for (const candidate of eligible) {
      if (chosen.length >= targetCount) break;
      const unitKobo = candidate.priceKobo;
      if (tierBudget.maxKobo !== null && runningKobo + unitKobo > tierBudget.maxKobo && chosen.length > 0) {
        continue;
      }
      // Never put the same active ingredient in a pack twice, whatever brand it is sold under
      const { ingredientKeys } = candidate;
      if (ingredientKeys.some((key) => pickedIngredients.has(key))) continue;
      ingredientKeys.forEach((key) => pickedIngredients.add(key));
      chosen.push(candidate);
      runningKobo += unitKobo;
    }
    if (tierBudget.minKobo !== null && tierBudget.maxKobo !== null) {
      chosen = raiseToMinimum(chosen, tierBudget.minKobo, tierBudget.maxKobo);
    }

    const picked: DraftPackItem[] = chosen.map((candidate) => {
      const profile = candidate.product.clinicalProfile;
      const ingredients = profile?.activeIngredients || [];
      const doseAmount = profile?.servingSize || `1 ${profile?.dosageForm || candidate.product.dosageForm || 'unit'}`;
      const matchedSummary = candidate.matchedGoals.length
        ? `Aligned with reported profile priorities (${candidate.matchedGoals.slice(0, 2).join(', ')}).`
        : `Selected as supportive foundational wellness option within ${packName} budget tier.`;

      return {
        supplementId: candidate.product.id,
        name: candidate.product.name,
        quantity: 1,
        unitPriceKobo: candidate.priceKobo,
        lineTotalKobo: candidate.priceKobo,
        dosageForm: profile?.dosageForm || candidate.product.dosageForm || null,
        verifiedStatus: profile?.verifiedStatus || 'unverified',
        doseAmount,
        doseFrequency: 'Once daily',
        doseTiming: 'With a meal',
        durationDays: 30,
        dosingNotes: profile?.warnings?.[0] || 'Confirm exact label serving size during pharmacist review.',
        rationale: matchedSummary,
        evidenceRefs: referencesForProduct(candidate.product.name, ingredients),
      };
    });

    const budgetEval = evaluatePackBudget({
      packId,
      budgetMinKobo: tierBudget.minKobo,
      budgetMaxKobo: tierBudget.maxKobo,
      items: picked,
    });

    return {
      packId,
      packName,
      rationale: picked.length
        ? `Draft ${packName} regimen (${picked.length} item${picked.length === 1 ? '' : 's'}) structured as clinical decision support for pharmacist verification.`
        : `No verified in-stock gallery supplements fit the ${packName} constraints; review outside-gallery requests.`,
      budgetMinKobo: tierBudget.minKobo,
      budgetMaxKobo: tierBudget.maxKobo,
      computedTotalKobo: budgetEval.computedTotalKobo,
      withinBudget: budgetEval.withinBudget,
      budgetStatus: budgetEval.budgetStatus,
      budgetOverrideReason: null,
      items: picked,
      nutrientTotals: [],
    };
  };

  const packs: DraftPackProposal[] = [
    buildTier('economic', 'Economic', 2),
    buildTier('doctors_choice', "Doctor's Choice", 3),
    buildTier('premium_offer', 'Premium Offer', 4),
  ];

  const outsideGallerySuggestions: OutsideGallerySuggestion[] = [];
  if (eligible.length < 2) {
    outsideGallerySuggestions.push({
      productName: 'Verified Adult Multivitamin & Mineral (30-day pack)',
      activeIngredient: 'Multivitamin/Mineral Complex',
      suggestedDose: '1 tablet once daily with food',
      rationale: 'Live gallery has fewer than 2 eligible non-conflicting verified products for this Benfek budget/allergy profile.',
      estimatedPriceNaira: input.budgetMaxNaira ? Math.round(input.budgetMaxNaira * 0.4) : null,
      evidenceRefs: [VERIFIED_CLINICAL_REFERENCES.NIH_ODS_MULTIVITAMIN],
    });
  }
  if (/fish|shellfish|marine/i.test(input.allergies.join(' '))) {
    const hasAlgae = eligible.some((e) => /algae|vegan\s*omega/i.test(e.product.name));
    if (!hasAlgae) {
      outsideGallerySuggestions.push({
        productName: 'Algae-Derived Omega-3 (EPA/DHA) Softgels',
        activeIngredient: 'Algal EPA/DHA',
        suggestedDose: '1 softgel once daily with meal',
        rationale: 'Suggested non-marine Omega-3 alternative because Benfek reported fish/shellfish allergy.',
        estimatedPriceNaira: null,
        evidenceRefs: [VERIFIED_CLINICAL_REFERENCES.NIH_ODS_OMEGA3],
      });
    }
  }

  return { packs, outsideGallerySuggestions };
}

export type AiProviderId = 'gemini' | 'openai' | 'anthropic' | 'deterministic';

export interface AiProviderStatus {
  id: AiProviderId;
  label: string;
  model: string;
  configured: boolean;
}

const DEFAULT_LLM_ORDER: Array<'gemini' | 'openai' | 'anthropic'> = ['gemini', 'openai', 'anthropic'];

const CLINICAL_SYSTEM_PROMPT = [
  'You are a clinical pharmacy decision-support assistant for a supplement curation workspace.',
  'Never diagnose nutrient deficiencies or medical conditions.',
  'Only reference supplementId values present in the provided gallery JSON; never invent products or URLs.',
  'Respect allergies, drug-supplement interactions, and tier budget ceilings.',
  'Return strictly valid JSON with keys:',
  '- "packRationales": object mapping "economic", "doctors_choice", "premium_offer" to concise clinical rationale strings.',
  '- "itemDosing": object mapping supplementId string to { "doseAmount": string, "doseFrequency": string, "doseTiming": string, "rationale": string }.',
].join(' ');

function getProviderSecret(provider: 'gemini' | 'openai' | 'anthropic'): string {
  if (provider === 'gemini') return (process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY || '').trim();
  if (provider === 'openai') return (process.env.OPENAI_API_KEY || '').trim();
  return (process.env.ANTHROPIC_API_KEY || '').trim();
}

function getProviderModel(provider: 'gemini' | 'openai' | 'anthropic', explicitGlobalOverride = false): string {
  const globalOverride = explicitGlobalOverride ? process.env.RESEARCHER_AI_MODEL?.trim() : '';
  if (provider === 'gemini') return process.env.GEMINI_MODEL?.trim() || globalOverride || 'gemini-2.5-flash';
  if (provider === 'openai') return process.env.OPENAI_MODEL?.trim() || globalOverride || 'gpt-4o-mini';
  return process.env.ANTHROPIC_MODEL?.trim() || globalOverride || 'claude-3-5-haiku-latest';
}

export function resolveProviderOrder(preferredProvider?: string | null): Array<'gemini' | 'openai' | 'anthropic'> {
  const normalizedPreferred = String(preferredProvider || '').trim().toLowerCase();
  if (normalizedPreferred === 'deterministic') return [];

  const envListRaw = (process.env.RESEARCHER_AI_PROVIDERS || process.env.RESEARCHER_AI_PROVIDER || '').trim().toLowerCase();
  if (!normalizedPreferred && envListRaw === 'deterministic') return [];

  const configuredOrder: Array<'gemini' | 'openai' | 'anthropic'> = [];
  const pushValid = (name: string) => {
    if ((name === 'gemini' || name === 'openai' || name === 'anthropic') && !configuredOrder.includes(name)) {
      configuredOrder.push(name);
    }
  };

  if (normalizedPreferred && normalizedPreferred !== 'auto') pushValid(normalizedPreferred);
  if (envListRaw && envListRaw !== 'auto') {
    for (const token of envListRaw.split(',')) pushValid(token.trim());
  }
  for (const fallback of DEFAULT_LLM_ORDER) pushValid(fallback);

  return configuredOrder.filter((provider) => Boolean(getProviderSecret(provider)));
}

export function listConfiguredAiProviders(): { defaultOrder: AiProviderId[]; providers: AiProviderStatus[] } {
  const activeLlms = resolveProviderOrder('auto');
  const providers: AiProviderStatus[] = [
    { id: 'gemini', label: 'Google Gemini', model: getProviderModel('gemini'), configured: Boolean(getProviderSecret('gemini')) },
    { id: 'openai', label: 'OpenAI', model: getProviderModel('openai'), configured: Boolean(getProviderSecret('openai')) },
    { id: 'anthropic', label: 'Anthropic Claude', model: getProviderModel('anthropic'), configured: Boolean(getProviderSecret('anthropic')) },
    { id: 'deterministic', label: 'Deterministic Clinical Rules', model: 'hls-clinical-rules-v1', configured: true },
  ];
  return {
    defaultOrder: [...activeLlms, 'deterministic'],
    providers,
  };
}

function extractJsonObject(rawText: string): Record<string, any> | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callGeminiProvider(modelName: string, apiKey: string, userPayload: string): Promise<Record<string, any> | null> {
  const baseUrl = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const response = await axios.post(
    `${baseUrl}/models/${encodeURIComponent(modelName)}:generateContent`,
    {
      systemInstruction: { parts: [{ text: CLINICAL_SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: userPayload }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    },
    {
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      timeout: 25000,
    },
  );
  const parts = response.data?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts) ? parts.map((p: any) => p?.text || '').join('\n') : '';
  return extractJsonObject(text);
}

async function callOpenAiProvider(modelName: string, apiKey: string, userPayload: string): Promise<Record<string, any> | null> {
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const response = await axios.post(
    `${baseUrl}/chat/completions`,
    {
      model: modelName,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: CLINICAL_SYSTEM_PROMPT },
        { role: 'user', content: userPayload },
      ],
    },
    {
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      timeout: 25000,
    },
  );
  const content = response.data?.choices?.[0]?.message?.content;
  return extractJsonObject(typeof content === 'string' ? content : '');
}

async function callAnthropicProvider(modelName: string, apiKey: string, userPayload: string): Promise<Record<string, any> | null> {
  const baseUrl = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com/v1').replace(/\/$/, '');
  const response = await axios.post(
    `${baseUrl}/messages`,
    {
      model: modelName,
      max_tokens: 2048,
      temperature: 0.2,
      system: CLINICAL_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPayload }],
    },
    {
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      timeout: 25000,
    },
  );
  const blocks = response.data?.content;
  const text = Array.isArray(blocks) ? blocks.map((b: any) => b?.text || '').join('\n') : '';
  return extractJsonObject(text);
}

function applyLlmRefinements(
  baselinePacks: DraftPackProposal[],
  parsed: Record<string, any>,
): DraftPackProposal[] {
  const packRationales = parsed.packRationales && typeof parsed.packRationales === 'object' ? parsed.packRationales : {};
  const itemDosing = parsed.itemDosing && typeof parsed.itemDosing === 'object' ? parsed.itemDosing : {};
  return baselinePacks.map((pack) => ({
    ...pack,
    rationale: typeof packRationales[pack.packId] === 'string' && packRationales[pack.packId].trim()
      ? packRationales[pack.packId].trim().slice(0, 1000)
      : pack.rationale,
    items: pack.items.map((item) => {
      const override = itemDosing[String(item.supplementId)];
      if (!override || typeof override !== 'object') return item;
      return {
        ...item,
        doseAmount: typeof override.doseAmount === 'string' && override.doseAmount.trim() ? override.doseAmount.trim().slice(0, 100) : item.doseAmount,
        doseFrequency: typeof override.doseFrequency === 'string' && override.doseFrequency.trim() ? override.doseFrequency.trim().slice(0, 100) : item.doseFrequency,
        doseTiming: typeof override.doseTiming === 'string' && override.doseTiming.trim() ? override.doseTiming.trim().slice(0, 120) : item.doseTiming,
        rationale: typeof override.rationale === 'string' && override.rationale.trim() ? override.rationale.trim().slice(0, 600) : item.rationale,
      };
    }),
  }));
}

async function tryExternalLlmRefinement(
  input: PiiStrippedBenfekInput,
  gallery: GalleryProductInput[],
  baseline: { packs: DraftPackProposal[]; outsideGallerySuggestions: OutsideGallerySuggestion[] },
  preferredProvider?: string | null,
): Promise<{ provider: string; modelName: string; packs: DraftPackProposal[]; outsideGallerySuggestions: OutsideGallerySuggestion[] }> {
  const providerChain = resolveProviderOrder(preferredProvider);
  if (!providerChain.length) {
    return {
      provider: 'deterministic_clinical_engine',
      modelName: 'hls-clinical-rules-v1',
      ...baseline,
    };
  }

  const gallerySummary = gallery.slice(0, 60).map((item) => ({
    id: item.id,
    name: item.name,
    priceNaira: item.price,
    stock: item.stock,
    dosageForm: item.clinicalProfile?.dosageForm || item.dosageForm,
    verified: item.clinicalProfile?.verifiedStatus === 'verified',
    ingredients: item.clinicalProfile?.activeIngredients || [],
  }));
  const userPayload = JSON.stringify({ benfekClinicalProfile: input, gallery: gallerySummary, draftPacks: baseline.packs });
  const singleConfigured = providerChain.length === 1;

  for (const provider of providerChain) {
    const apiKey = getProviderSecret(provider);
    if (!apiKey) continue;
    const modelName = getProviderModel(provider, singleConfigured);
    try {
      const parsed =
        provider === 'gemini'
          ? await callGeminiProvider(modelName, apiKey, userPayload)
          : provider === 'openai'
            ? await callOpenAiProvider(modelName, apiKey, userPayload)
            : await callAnthropicProvider(modelName, apiKey, userPayload);

      if (!parsed) {
        logWarning(`[ResearcherAI] ${provider} returned empty or invalid JSON; trying next provider`);
        continue;
      }

      return {
        provider,
        modelName,
        packs: applyLlmRefinements(baseline.packs, parsed),
        outsideGallerySuggestions: baseline.outsideGallerySuggestions,
      };
    } catch (error) {
      logWarning(`[ResearcherAI] ${provider} request failed; trying next provider`, error instanceof Error ? error.message : 'Unknown error');
    }
  }

  return {
    provider: 'deterministic_clinical_engine',
    modelName: 'hls-clinical-rules-v1',
    ...baseline,
  };
}

export async function generateClinicalDrafts(
  input: PiiStrippedBenfekInput,
  gallery: GalleryProductInput[],
  preferredProvider?: string | null,
) {
  const galleryMap = new Map(gallery.map((item) => [item.id, item]));
  const baseline = buildDeterministicDraftPacks(input, gallery);
  const generated = await tryExternalLlmRefinement(input, gallery, baseline, preferredProvider);
  const evaluated = evaluateClinicalSafety(input, generated.packs, galleryMap);

  const initialStatus = evaluated.missingInfoQuestions.some((q) => /under 18|pregnancy|budget/i.test(q))
    ? 'needs_information'
    : 'draft';

  return {
    provider: generated.provider,
    modelName: generated.modelName,
    status: initialStatus,
    packs: evaluated.packs,
    safetyFlags: evaluated.safetyFlags,
    missingInfoQuestions: evaluated.missingInfoQuestions,
    outsideGallerySuggestions: generated.outsideGallerySuggestions,
  };
}
