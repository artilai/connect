import { createBotApi } from "./bot-api";
import { TelegramChannel } from "./channel";

export const channel = new TelegramChannel(createBotApi());
