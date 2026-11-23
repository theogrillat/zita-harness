import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Test-only pi extension: a model that makes the tool calls listed in
 * `ZITA_TEST_TOOL_CALLS` (JSON `[{ name, arguments }]`) for each prompt, then
 * answers "done". Loaded with `-e` by the smoke test; never shipped.
 */
export default function scriptedModel(pi: ExtensionAPI): void {
  type Call = { name: string; arguments: Parameters<typeof fauxToolCall>[1] };
  const calls = JSON.parse(process.env["ZITA_TEST_TOOL_CALLS"] ?? "[]") as Call[];
  const faux = fauxProvider({ provider: "zita-test", models: [{ id: "scripted" }] });
  const turn = () => [
    fauxAssistantMessage(calls.map((c, index) => fauxToolCall(c.name, c.arguments, { id: `call-${index}` })), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ];
  faux.setResponses([...turn(), ...turn(), ...turn()]);
  pi.registerProvider(faux.provider);
}
