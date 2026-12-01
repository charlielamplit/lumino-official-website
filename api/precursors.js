/**
 * POST /api/precursors — AI precursor suggestion.
 *
 * Align with sumaorong/CBAM app/api/precursors/route.ts:
 * 1) Model proposes precursors (structure only; one-layer rules live in the prompt).
 * 2) Server dedupes by cnCode and overwrites estimateValue from tables.
 *
 * Do NOT drop same-category or off-table codes here — original route notes that
 * filtering steel-structure←plate / aluminium←unwrought Al wrongly empties results.
 */
import { getCalculatorLookup } from "./_lib/cbam-lookup.js";
import { verifyCalculatorAiAccess } from "./_lib/calculator-ai-access.js";
import {
  precursorModelConfigured,
  suggestPrecursorsWithModel,
} from "./_lib/precursor-model.js";
import { checkPrecursorProposals, digitsOnly, normalizePrecursorCode, precursorModelContext } from "./_lib/precursor-suggestions.js";

export { normalizePrecursorCode };

export default async function handler(request, response) {
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  // UI language of the caller; only affects the wording of error messages.
  let en = false;
  const msg = (zh, enText) => (en ? enText : zh);
  if (String(request.method || "").toUpperCase() !== "POST") {
    response.statusCode = 405;
    response.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  try {
    const body = typeof request.body === "object" && request.body
      ? request.body
      : JSON.parse(String(request.body || "{}"));
    en = body.lang === "en";
    const cnCode = digitsOnly(body.cnCode);
    const productDesc = String(body.productDesc || "");
    const productionRoute = String(body.productionRoute || "").slice(0, 400).trim();
    const country = body.country || "China";
    const year = Number(body.year) || 2026;

    if (!cnCode) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: msg("缺少 cnCode", "Missing cnCode.") }));
      return;
    }

    const lookup = await getCalculatorLookup();
    const { getCnCodeInfo } = lookup;
    if (!getCnCodeInfo(cnCode)) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: msg("成品 CN Code 不在当前计算器清单中", "This CN code is not in the current calculator list.") }));
      return;
    }
    if (!verifyCalculatorAiAccess(request.headers?.["x-calculator-ai-token"], cnCode)) {
      response.statusCode = 403;
      response.end(JSON.stringify({ error: msg("请先提交并确认保存咨询信息，再使用 AI 推算。", "Please submit your enquiry details and wait for confirmation before using the AI estimate.") }));
      return;
    }
    if (lookup.calculator.parameters.aiReferenceUnavailable?.includes(cnCode)) {
      response.statusCode = 422;
      response.end(JSON.stringify({ error: msg("该编码暂不提供 AI 参考情景，请联系人工核算", "AI reference scenarios are not available for this code; please ask for a manual calculation.") }));
      return;
    }
    // Commission steel guidance lists no relevant CBAM precursor for sintered ore.
    if (cnCode === "26011200") {
      response.statusCode = 200;
      response.end(JSON.stringify({ precursors: [], meta: { noPrecursorReason: "upstream", proposal_only: true } }));
      return;
    }
    if (!precursorModelConfigured()) {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: msg("未配置模型接口(检查 OPENAI_API_KEY / ADVISOR_OPENAI_API_KEY)", "The model service is not configured.") }));
      return;
    }
    const rawDesc = productDesc || getCnCodeInfo(cnCode)?.zh || getCnCodeInfo(cnCode)?.description || "";
    const desc = rawDesc.length > 250 ? rawDesc.slice(0, 250) : rawDesc;
    const modelContext = precursorModelContext(desc, productionRoute, lookup);

    let precursorsRaw = [];
    let modelId = "";
    try {
      const suggested = await suggestPrecursorsWithModel({
        cnCode,
        productDesc: modelContext,
        signal: AbortSignal.timeout(120000),
      });
      precursorsRaw = suggested.precursors;
      modelId = suggested.model;
    } catch (error) {
      const message = error instanceof Error ? error.message : "模型推测失败";
      const isTimeout = error instanceof Error && (
        error.name === "TimeoutError" || /timeout/i.test(message)
      );
      response.statusCode = isTimeout ? 504 : 502;
      response.end(JSON.stringify({
        error: isTimeout
          ? msg("前体推测超时(>120s)", "The precursor estimate timed out (>120 s). Please try again.")
          : en ? "The precursor estimate failed. Please try again." : `前体推测失败: ${message.slice(0, 200)}`,
      }));
      return;
    }

    if (precursorsRaw.length === 0 && /外购|购入|采购/.test(productionRoute)) {
      response.statusCode = 422;
      response.end(JSON.stringify({ error: msg("工艺说明包含外购投入，但模型未识别可核算前体；请补充具体品类后重试。", "The process description mentions purchased inputs, but no calculable precursor was identified. Please specify the product category and try again.") }));
      return;
    }
    const { precursors, rejected } = checkPrecursorProposals(precursorsRaw, { lookup, cnCode, country, year });

    if (rejected.length) {
      response.statusCode = 422;
      response.end(JSON.stringify({ error: msg(`前体 CN 码、排放因子或消耗量无法校验：${rejected.join(", ")}`, `The precursor CN code, emission factor or consumption could not be validated: ${rejected.join(", ")}`) }));
      return;
    }

    response.statusCode = 200;
    response.end(JSON.stringify({
      precursors,
      meta: { provider: "openai_compatible", model: modelId, proposal_only: true,
        noPrecursorReason: precursors.length ? null : "model_empty" },
    }));
  } catch (error) {
    const message = en
      ? "The precursor estimate failed. Please try again."
      : error instanceof Error ? error.message : "前体推测出错";
    response.statusCode = 500;
    response.end(JSON.stringify({ error: message }));
  }
}
