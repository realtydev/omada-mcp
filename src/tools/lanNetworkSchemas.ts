import { z } from 'zod';

const dhcpRangeSchema = z.object({
    ipaddrStart: z.string().min(1),
    ipaddrEnd: z.string().min(1),
});

const dhcpOptionSchema = z
    .object({
        code: z.number().int().min(1).max(254).describe('DHCP code, e.g. 15 domain, 42 NTP, 43 vendor-specific'),
        type: z.union([z.literal(0), z.literal(1), z.literal(2)]).describe('0 string, 1 IP, 2 hex array'),
        value: z.string().min(1),
    })
    .strict();

/** DHCP server settings shared by createLanNetwork and updateLanNetwork (Open API DhcpSettingConfig). */
export const dhcpSettingsSchema = z
    .object({
        enable: z.boolean(),
        ipRangePool: z.array(dhcpRangeSchema),
        leasetime: z.number().int().describe('Minutes (2-10080)'),
        dhcpns: z.enum(['auto', 'manual']).optional().describe('auto uses gateway DNS, manual uses priDns/sndDns'),
        priDns: z.string().min(1).optional().describe('Required for manual DNS'),
        sndDns: z.string().min(1).optional(),
        gateway: z.string().min(1).optional().describe('Client gateway override'),
        options: z.array(dhcpOptionSchema).optional(),
    })
    .strict()
    .refine((dhcp) => dhcp.dhcpns !== 'manual' || Boolean(dhcp.priDns), {
        message: 'priDns is required when dhcpns is "manual"',
        path: ['priDns'],
    });

export const lanProfileSettings = {
    nativeNetworkId: z.string().min(1).describe('Untagged network ID'),
    tagNetworkIds: z.array(z.string().min(1)).describe('Tagged network IDs'),
    poe: z.boolean(),
    spanningTreeEnable: z.boolean(),
    loopbackDetectEnable: z.boolean(),
    portIsolationEnable: z.boolean(),
    lldpMedEnable: z.boolean(),
};
