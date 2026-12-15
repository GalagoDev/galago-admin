import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";

import {
  getTelegramArticleOverrideText,
  parseTelegramArticleAndAmount,
  parseTelegramPackageCount,
  type TelegramOrderDraft,
} from "@/lib/telegram-orders";
import { phoneCandidatesFromText, resolveOrderPhone, verifyImagePhone } from "@/lib/order-phone";
import { intakeZip, numberedLocality, textPostalSource, type PostalSource } from "@/lib/order-postal";
import { normalizeBosnianText } from "@/lib/bih-postal";

const DEFAULT_MODEL = "gpt-5.6-luna";
const API_TIMEOUT_MS = 45_000;

const telegramOrderSchema = z
  .object({
    primalac: z.string().describe("Customer full name. Empty string if not visible."),
    brojTelefona: z.string().describe("Copy the complete phone exactly as written, including all final digits. Do not normalize, shorten, correct or guess. Empty if unreadable."),
    grad: z.string().describe("Verbatim delivery town/locality, not a postal code. Empty if not explicitly given."),
    printedZip: z.string().describe("Verbatim customer postal code only if printed as part of the delivery address, otherwise empty. Never infer."),
    adresa: z.string().describe("Shipping street/address. Preserve the complete locality and number if that is the only address (e.g. Bratunac 131)."),
    artikal: z.string().describe("Product name from the last user-provided item text, without its trailing price."),
    brojPaketa: z.string().describe("Number of packages when explicitly stated; otherwise 1."),
    ukupanIznos: z.string().describe("Final customer payment amount from the item caption/text, without currency; empty if absent."),
  })
  .strict();

function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY nije podešen na Hostingeru.");
  }

  return new OpenAI({ apiKey });
}

function cleanup(value: unknown) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function imageDataUrl(imageBytes: ArrayBuffer, mimeType: string) {
  return `data:${mimeType};base64,${Buffer.from(imageBytes).toString("base64")}`;
}

function normalizeDraft(
  order: z.infer<typeof telegramOrderSchema>,
  artikalOverride: string,
  sourceText: string,
  image: boolean,
  postalSource: PostalSource,
): TelegramOrderDraft {
  const override = parseTelegramArticleAndAmount(artikalOverride);
  const extracted = parseTelegramArticleAndAmount(order.artikal);
  const modelAmount = cleanup(order.ukupanIznos).match(/\d+(?:[.,]\d{1,2})?/)?.[0]?.replace(",", ".") || "";
  const amount = override.amount || modelAmount || extracted.amount;
  const grad = intakeZip(postalSource, order.adresa);
  const modelPackageCount = cleanup(order.brojPaketa).match(/^\d{1,2}$/)?.[0] || "";
  const parsedModelPackageCount = Number(modelPackageCount);
  const brojPaketa = parseTelegramPackageCount(sourceText)
    || (Number.isInteger(parsedModelPackageCount) && parsedModelPackageCount > 0 ? modelPackageCount : "")
    || "1";

  return {
    primalac: cleanup(order.primalac),
    brojTelefona: resolveOrderPhone(sourceText, order.brojTelefona, image),
    grad,
    postalSource,
    adresa: cleanup(order.adresa),
    artikal: override.artikal || extracted.artikal,
    brojPaketa,
    otkupnina: amount,
    vrijednostPosiljke: amount,
    dop: "1",
    zamjena: "0",
  };
}

function assertUsableOrder(order: TelegramOrderDraft) {
  if (!order.primalac && !order.brojTelefona && !order.adresa) {
    throw new Error("OpenAI nije pronašao dovoljno podataka za narudžbu.");
  }
}

function openAIErrorMessage(error: unknown) {
  const status = typeof error === "object" && error && "status" in error ? (error as { status?: unknown }).status : undefined;
  if (status === 401) return "OpenAI API key nije ispravan.";
  if (status === 429) return "OpenAI quota/billing limit je potrošen. Provjeri credits/billing.";
  if (status === 400) return "OpenAI nije prihvatio sliku ili format poruke.";
  return error instanceof Error ? error.message : "OpenAI obrada nije uspjela.";
}


function getArtikalOverride(input: { text?: string; caption?: string }) {
  return getTelegramArticleOverrideText(input.caption || input.text || "");
}

function systemPrompt() {
  return `You extract one Galago delivery order for Google Sheets.

Return only the structured JSON fields. Do not include explanations.

Rules:
- Intake language is Bosnian/Croatian/Serbian; preserve names and addresses in Latin script.
- Primalac is the customer full name, not page/admin labels unless it is also the customer name.
- Copy Broj telefona EXACTLY as written, digit by digit, including the last digit. Do not normalize country prefixes, shorten to a standard length, correct, or guess missing digits. Bosnia numbers may have 9 OR 10 digits including the initial zero. The app handles normalization. If unclear or missing, return an empty string.
- Copy the exact delivery locality in Grad and any explicitly written delivery ZIP in printedZip. Never supply a code from memory. Keep locality qualifiers, including Istocno, Donja and Gornja.
- Adresa is the street/place/address only, without ZIP/city when separable.
- Artikal must be the product portion of the final user-provided item text. If an image caption or text below the image is provided separately, treat it as authoritative.
- "SDS" is an amount marker and must never be included in Artikal. Example: "Komoda serena\nSDS 139" means Artikal="Komoda serena" and ukupanIznos="139".
- Broj paketa is the explicitly written package count, such as "Paketa 2", "Paket: 2", or "2 paketa". Use 1 when it is not written.
- A package-count line is metadata and must never become Artikal or ukupanIznos.
- The authoritative item text may also end with a plain total, such as "Komoda serena - 139 KM".
- ukupanIznos is the final amount the customer pays, not an older offer price or delivery fee. Leave it empty when the final item text has no amount.
- Do not infer Artikal from older price/offer discussion when a later item caption/text exists.
- Extract Primalac, Broj telefona, Grad, Adresa, Artikal, Broj paketa, and ukupanIznos.
- Do not extract DOP or zamjena. The app supplies those defaults.`;
}

async function extractWithOpenAI(input: {
  text?: string;
  imageBytes?: ArrayBuffer;
  mimeType?: string;
  caption?: string;
}) {
  const client = getOpenAIClient();
  const model = process.env.OPENAI_ORDER_MODEL || DEFAULT_MODEL;
  const artikalOverride = getArtikalOverride(input);
  const sourceText = [input.text, input.caption].filter(Boolean).join("\n");
  const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
    {
      type: "text",
      text: [
        "Extract the order from this Telegram/Facebook intake message.",
        artikalOverride ? `Authoritative Artikal text:\n${artikalOverride}` : "",
        input.text ? `Message text:\n${input.text}` : "",
        input.caption ? `Image caption:\n${input.caption}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];

  if (input.imageBytes && input.mimeType) {
    content.push({
      type: "image_url",
      image_url: {
        url: imageDataUrl(input.imageBytes, input.mimeType),
        detail: "high",
      },
    });
  }

  try {
    const completion = await client.chat.completions.create(
      {
        model,
        reasoning_effort: "none",
        max_completion_tokens: 500,
        messages: [
          { role: "developer", content: systemPrompt() },
          { role: "user", content },
        ],
        response_format: zodResponseFormat(telegramOrderSchema, "telegram_order"),
      },
      { timeout: API_TIMEOUT_MS }
    );

    const raw = completion.choices[0]?.message?.content;
    if (!raw) throw new Error("OpenAI nije vratio narudžbu.");

    const parsed = telegramOrderSchema.parse(JSON.parse(raw));
    if (!cleanup(parsed.adresa) || /^(-|bb|\d{1,4})$/i.test(cleanup(parsed.adresa))) {
      const line = numberedLocality(sourceText, parsed.grad);
      if (line) {
        parsed.adresa = line;
        if (!parsed.grad) parsed.grad = line.replace(/\s+(?:(?:br\.?|broj)\s*)?(?:\d{1,4}[a-z]?(?:\/\d{1,3})?|b\.?\s*b\.?)$/iu, "");
      }
    }
    let postal = textPostalSource(sourceText, parsed.grad, parsed.printedZip);
    if (input.imageBytes && input.mimeType) {
      // Read independently, without showing the first reading, so a plausible wrong digit is not silently accepted.
      const verification = await client.chat.completions.create({
        model,
        reasoning_effort: "none",
        max_completion_tokens: 150,
        messages: [{ role: "user", content: [
          { type: "text", text: "Independently copy the delivery phone (all digits), locality including any qualifiers, and postal code exactly as printed in the delivery address. Never look up or infer any field; use an empty string if missing or unclear." },
          { type: "image_url", image_url: { url: imageDataUrl(input.imageBytes, input.mimeType), detail: "high" } },
        ] }],
        response_format: zodResponseFormat(z.object({ phone: z.string(), city: z.string(), zip: z.string() }).strict(), "delivery_check"),
      }, { timeout: API_TIMEOUT_MS });
      const checked = z.object({ phone: z.string(), city: z.string(), zip: z.string() }).parse(JSON.parse(verification.choices[0]?.message?.content || "{}"));
      if (!phoneCandidatesFromText(sourceText).length) verifyImagePhone(parsed.brojTelefona, checked.phone);
      const cities = [...new Set([postal.city, parsed.grad, checked.city].map(normalizeBosnianText).filter(Boolean))];
      const zips = [...new Set([postal.zip, parsed.printedZip, checked.zip].map(s => s.trim()).filter(Boolean))];
      const conflict = postal.conflict || cities.length > 1 || zips.length > 1
        || (!postal.city && normalizeBosnianText(parsed.grad) !== normalizeBosnianText(checked.city))
        || (!postal.zip && parsed.printedZip.trim() !== checked.zip.trim());
      postal = { city: postal.city || parsed.grad || checked.city, zip: zips.join(" / "),
        conflict, inline: postal.inline, uncertain: postal.uncertain || conflict };
    }
    const order = normalizeDraft(parsed, artikalOverride, sourceText, Boolean(input.imageBytes), postal);
    assertUsableOrder(order);
    return order;
  } catch (error) {
    throw new Error(openAIErrorMessage(error));
  }
}

export function extractTelegramOrderFromText(text: string) {
  return extractWithOpenAI({ text });
}

export function extractTelegramOrderFromImage(input: {
  imageBytes: ArrayBuffer;
  mimeType: string;
  caption?: string;
}) {
  return extractWithOpenAI(input);
}
