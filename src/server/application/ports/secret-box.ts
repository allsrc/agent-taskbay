import type { ChannelRecord, Sealed } from "../../domain/channel-model";
import type { JsonValue } from "../../domain/persistence-model";

/** Seals a value to the place it is stored, for example `channels/<organization>/<id>`. Copied to another row it does not open. */
export interface SecretBox {
  seal(place: string, value: JsonValue): Promise<Sealed>;
  /** Throws when the value is not of this place or its key is missing. The error never says which. */
  open(place: string, sealed: Sealed): Promise<JsonValue>;
  /** A code that only this installation can compute, for the same place always the same one. `digits`: 8 digits to type. */
  code(place: string, form: "digits"): string;
}

/** The place of a channel's own secrets. */
export const channelSecretPlace = ({ organizationId, id }: Pick<ChannelRecord, "organizationId" | "id">) => `channels/${organizationId}/${id}`;
