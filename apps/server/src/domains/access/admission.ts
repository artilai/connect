import type { Access, Admission, Refusal } from "./schema";

export type Arrival = {
  fromSelf: boolean;
  access: Access;
  from: string;
  username: string | null;
  group: string | null;
  fromTeam: boolean;
  fromVerified: boolean;
};

export function admit(arrival: Arrival): Refusal | null {
  if (arrival.fromSelf) return "self";

  const listed = isListed(arrival);

  if (arrival.access.admit === "list" && !listed) return "sender";

  if (arrival.access.admit === "team" && !arrival.fromTeam && !listed) return "outsider";

  if (arrival.access.admit !== "anyone" && !arrival.fromVerified) return "unverified";

  return null;
}

export function toAdmission(arrival: Arrival): Admission {
  if (!arrival.fromVerified) return "anyone";

  if (arrival.fromTeam) return "team";

  return isListed(arrival) ? "listed" : "anyone";
}

function isListed({ access, from, username, group }: Arrival) {
  return access.senders.some(
    (sender) => sender === from || sender === username || sender === group,
  );
}
