import type { BotDelivery, CompiledBlueprint } from "@relay/core";
import type { BotRegistry } from "./registry";

type Client = { json<T = unknown>(route: string, body?: unknown): Promise<T> };

/**
 * 원격 서버에 방금 만든 전달이 이 PC의 봇 앞으로 온 것이면, 디스패처의 차례를 기다리지 않고 여기서 바로 넘기고 결과를 서버에 보고한다.
 * 다른 쪽(디스패처)이 먼저 가져갔으면 그대로 둔다.
 */
export async function deliverHere(client: Client, bots: Pick<BotRegistry, "deliver">, delivery: BotDelivery, compiled: CompiledBlueprint): Promise<BotDelivery> {
  const route = `/api/v1/deliveries/${encodeURIComponent(delivery.id)}`;
  const { deviceId } = delivery;
  try { await client.json(`${route}/claim`, { deviceId }); } catch { return delivery; }
  try {
    const receipt = await bots.deliver({
      deliveryId: delivery.id,
      blueprintId: delivery.blueprintId ?? compiled.blueprintId,
      blueprintTitle: delivery.blueprintTitle,
      target: { adapterId: delivery.adapterId, targetId: delivery.targetId, deviceId, label: delivery.targetName, options: delivery.options },
      subject: delivery.subject,
      extraNote: delivery.extraNote,
      deliveryStyle: delivery.deliveryStyle,
      compiled,
      options: delivery.options,
    });
    return (await client.json<{ delivery: BotDelivery }>(`${route}/report`, { deviceId, ...receipt })).delivery;
  } catch (error) {
    const message = error instanceof Error ? error.message : "로컬 봇 전달에 실패했습니다.";
    const reported = await client.json<{ delivery: BotDelivery }>(`${route}/report`, { deviceId, state: "failed", error: message }).catch(() => null);
    return reported?.delivery ?? { ...delivery, state: "failed", error: message };
  }
}
