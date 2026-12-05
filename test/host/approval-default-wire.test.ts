import { expect, test } from "bun:test";

import {
    encodeHostResponse,
    HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
    HOST_PROTOCOL_VERSION,
    parseHostRequest,
    type HostIdentityResponse,
} from "../../src/host/protocol.ts";

test("@core host identity requests opt in to the approval default", () => {
    expect(parseHostRequest('{"type":"host_identity"}')).toEqual({ type: "host_identity" });
    expect(parseHostRequest('{"type":"host_identity","include_approval_default":true}'))
        .toEqual({ type: "host_identity", include_approval_default: true });
    for (const value of [false, null, "true", 1]) {
        expect(parseHostRequest(JSON.stringify({ type: "host_identity", include_approval_default: value })))
            .toEqual({ type: "host_identity" });
    }
    const identity: HostIdentityResponse = {
        type: "host_identity", pid: 42, started_at: "2026-12-05T00:00:00Z",
        protocol_version: HOST_PROTOCOL_VERSION,
        minimum_compatible_protocol_version: HOST_MIN_COMPATIBLE_PROTOCOL_VERSION,
        build_id: "test", approval_default: "team_review",
    };
    expect(JSON.parse(encodeHostResponse(identity))).toEqual(identity);
});
