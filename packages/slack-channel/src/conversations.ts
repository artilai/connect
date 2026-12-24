import { z } from "zod";

// Slack ids start with U or W for a person, C or G for a channel and D for a direct message.
// TODO: a name can pass to someone else, like a renamed channel's. Keep Slack's ids underneath,
// which needs the contract to read an address with the bot's token.
const personId = /^[UW][A-Z0-9]{8,}$/v;

const channelId = /^[CG][A-Z0-9]{8,}$/v;

// A Slack channel's name is lowercase or caseless letters and their marks, digits, dashes and
// underscores.
const channelName = /^#[\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}_\-]{1,80}$/v;

export function isPerson(id: string) {
  return personId.test(id);
}

export function isEmail(value: string) {
  return z.email().safeParse(value).success;
}

export function isDirectMessage(id: string) {
  return id.startsWith("D");
}

export function botAddress(username: string) {
  return `@${username}`;
}

export function channelAddress(name: string) {
  return `#${name}`;
}

export function readSender(value: string) {
  const sender = value.trim();
  const lowercase = sender.toLowerCase();

  if (isEmail(lowercase) || channelName.test(lowercase)) return lowercase;

  return personId.test(sender.toUpperCase()) ? sender.toUpperCase() : null;
}

export function readRecipient(value: string) {
  const id = value.trim().toUpperCase();

  return readSender(value) ?? (channelId.test(id) ? id : null);
}
