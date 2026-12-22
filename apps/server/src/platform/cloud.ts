import { AppError } from "@artil/errors";

const cloudChannels = new Map([
  ["email", "Email"],
  ["sms", "SMS"],
]);

export function onlyInCloud(feature: string) {
  return new AppError({
    code: "forbidden",
    message: `${feature} is only in Artil Cloud (artil.ai)`,
  });
}

export function missingChannel(kind: string) {
  const cloudChannel = cloudChannels.get(kind);

  if (cloudChannel) return onlyInCloud(cloudChannel);

  return new AppError({ code: "invalid_input", message: `This server has no ${kind} channel` });
}
