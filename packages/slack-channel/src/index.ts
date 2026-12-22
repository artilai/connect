import { SlackChannel } from "./channel";
import { createWebApi } from "./web-api";

export const channel = new SlackChannel(createWebApi());
