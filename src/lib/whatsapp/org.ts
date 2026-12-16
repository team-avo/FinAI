/**
 * The company the WhatsApp bot works for, until each sender is linked to their
 * own company. Set WHATSAPP_ORG_ID to point the bot at another company's books;
 * without it the bot works for AdvertOut, as before.
 */
export const WHATSAPP_ORG_ID = process.env.WHATSAPP_ORG_ID?.trim() || "advertout";
