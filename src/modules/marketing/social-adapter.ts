/**
 * Ponto único para publicar em rede social por API. Nenhum provedor está integrado: a resposta é sempre
 * "não configurado" e nada é marcado como publicado. O registro manual segue em publications.ts.
 */
import { PUBLISH_CHANNELS, type PublishChannel } from "./publications";

export type SocialStatus = { configured: false; message: string };

export const socialStatus = (channel: PublishChannel): SocialStatus => ({
  configured: false,
  message: `Publicação automática em ${PUBLISH_CHANNELS[channel]?.label ?? channel}: não configurado. Publique manualmente e registre o endereço.`,
});

/** Quando houver integração oficial, ela entra aqui. */
export async function publishViaApi(channel: PublishChannel): Promise<{ ok: false; reason: "not_configured"; message: string }> {
  return { ok: false, reason: "not_configured", message: socialStatus(channel).message };
}
