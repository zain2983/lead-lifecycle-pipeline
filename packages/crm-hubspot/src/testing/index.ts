// Test doubles. Nothing these return is a HubSpot response.

export {
  DEFAULT_DEAL_PIPELINE,
  type FakeAnswer,
  type FakeContact,
  type FakeHubSpot,
  type FakeHubSpotOptions,
  type FakePipeline,
  type FakeProperty,
  type FakeRequest,
  startFakeHubSpot,
} from "./fake-hubspot.ts";
export {
  type FakeTokenHandler,
  type FakeTokenRequest,
  startFakeTokenServer,
  syntheticTokenResponse,
} from "./fake-token-server.ts";
