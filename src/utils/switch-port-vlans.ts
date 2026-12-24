import { z } from 'zod';

const ids = z.array(z.string()).nullish();
const lanProfileList = z.array(
    z.object({
        id: z.string(),
        name: z.string().nullish(),
        vlanConfigEnable: z.boolean().nullish(),
        networkTagsSetting: z.number().nullish(),
        nativeNetworkId: z.string().nullish(),
        tagNetworkIds: ids,
        untagNetworkIds: ids,
        voiceNetworkEnable: z.boolean().nullish(),
    })
);
export type LanProfile = z.infer<typeof lanProfileList>[number];

const ports = z.array(z.number()).nullish();
const portNetworkList = z
    .array(
        z.object({
            id: z.string(),
            vlan: z.number(),
            portLagNetworkInfo: z.object({ nativePorts: ports, tagPorts: ports, untagPorts: ports }),
        })
    )
    .min(1);
export type PortNetwork = z.infer<typeof portNetworkList>[number];

export interface PortVlans {
    native?: number;
    tagged: number[];
    untagged: number[];
}

/** Unreadable or unrecognized lists are undefined, never evidence that a profile or network is absent. */
export const parseLanProfiles = (value: unknown): LanProfile[] | undefined => lanProfileList.safeParse(value).data;
export const parsePortNetworks = (value: unknown): PortNetwork[] | undefined => portNetworkList.safeParse(value).data;

const sorted = (vlans: number[]) => [...new Set(vlans)].sort((a, b) => a - b);

export function portVlans(networks: PortNetwork[], port: number): PortVlans {
    const member = (key: 'nativePorts' | 'tagPorts' | 'untagPorts') =>
        sorted(networks.filter((network) => network.portLagNetworkInfo[key]?.includes(port)).map(({ vlan }) => vlan));
    const native = member('nativePorts');
    return { ...(native.length === 1 ? { native: native[0] } : {}), tagged: member('tagPorts'), untagged: member('untagPorts') };
}

/** Predict the VLANs a port gets by following a profile, or undefined when the profile cannot be resolved completely. */
export function profileVlans(profile: LanProfile, networks: PortNetwork[]): PortVlans | undefined {
    if (!profile.vlanConfigEnable || profile.voiceNetworkEnable) return undefined;
    const resolve = (networkIds: string[]) => networkIds.map((id) => networks.find((network) => network.id === id)?.vlan);
    const [native] = resolve([profile.nativeNetworkId ?? '']);
    const untagged = resolve(profile.untagNetworkIds ?? []);
    const allowed = networks.map(({ vlan }) => vlan);
    // 0 allows every other network, 1 blocks tagged networks and 2 uses the listed ones.
    const tagged =
        profile.networkTagsSetting === 0
            ? allowed
            : profile.networkTagsSetting === 1
              ? []
              : profile.networkTagsSetting === 2
                ? resolve(profile.tagNetworkIds ?? [])
                : [undefined];
    const known = (vlans: Array<number | undefined>): vlans is number[] => vlans.every((vlan) => vlan !== undefined);
    if (native === undefined || !known(untagged) || !known(tagged)) return undefined;
    const access = sorted([native, ...untagged]);
    return { native, tagged: sorted(tagged.filter((vlan) => !access.includes(vlan))), untagged: access };
}
