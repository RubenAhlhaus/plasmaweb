import { expect, test } from '../fixtures/webTest';
import {
  captureLinuxCncStatusFrames,
  validateLinuxCncStatusEnvelopeStrict,
} from '../helpers/websocketContract';

const STATUS_FRAME_TIMEOUT_MS = 15_000;
const MIN_PERIODIC_GAP_MS = 10;

test.describe('websocket-contract', () => {
  test('validates strict linuxcnc_status JSON contract', async ({ appPage }) => {
    // Listener first, then reload: new WebSocket handshake is observable (existing connection otherwise invisible).
    const frameCapturePromise = captureLinuxCncStatusFrames(appPage, 2, STATUS_FRAME_TIMEOUT_MS);
    await appPage.reload({ waitUntil: 'domcontentloaded' });

    const [first, second] = await frameCapturePromise;
    validateLinuxCncStatusEnvelopeStrict(first.message);
    validateLinuxCncStatusEnvelopeStrict(second.message);
    expect(
      second.receivedAt - first.receivedAt,
      `Expected periodic linuxcnc_status stream, but frame gap was ${
        second.receivedAt - first.receivedAt
      }ms`,
    ).toBeGreaterThanOrEqual(MIN_PERIODIC_GAP_MS);
  });
});
