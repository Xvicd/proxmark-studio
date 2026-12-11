use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AclCounts {
    pub info: u32,
    pub warn: u32,
    pub bad: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AclFinding {
    pub kind: String,
    pub severity: String,
    pub sector: u8,
    pub block: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectorAcl {
    pub sector: u8,
    pub trailer_block: u16,
    pub blocks: u8,
    pub key_a: String,
    pub key_b: String,
    pub access: String,
    pub trailer_cond: u8,
    pub data_conds: Vec<u8>,
    pub findings: Vec<AclFinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpAcl {
    pub sectors: Vec<SectorAcl>,
    pub findings: Vec<AclFinding>,
    pub counts: AclCounts,
}

const DEFAULT_KEYS: [&str; 2] = ["FFFFFFFFFFFF", "000000000000"];

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02X}"));
    }
    out
}

fn sector_count(size: usize) -> Option<u8> {
    match size {
        320 => Some(5),
        1024 => Some(16),
        2048 => Some(32),
        4096 => Some(40),
        _ => None,
    }
}

fn blocks_per_sector(sector: u8) -> u8 {
    if sector < 32 {
        4
    } else {
        16
    }
}

fn first_block_of_sector(sector: u8) -> u16 {
    if sector < 32 {
        u16::from(sector) * 4
    } else {
        32 * 4 + (u16::from(sector) - 32) * 16
    }
}

fn valid_access_conditions(trailer: &[u8]) -> bool {
    let nd1 = trailer[6] & 0x0f;
    let nd2 = (trailer[6] >> 4) & 0x0f;
    let nd3 = trailer[7] & 0x0f;
    let d1 = (trailer[7] >> 4) & 0x0f;
    let d2 = trailer[8] & 0x0f;
    let d3 = (trailer[8] >> 4) & 0x0f;
    nd1 == (d1 ^ 0x0f) && nd2 == (d2 ^ 0x0f) && nd3 == (d3 ^ 0x0f)
}

/// Decode a MIFARE Classic access condition.
/// Mirrors mf_get_accesscondition() from the Iceman client: the three
/// trailer bytes are already stored inverted, and the high nibble of the
/// second byte carries C1, while the low/high nibbles of the third byte
/// carry C2/C3.
fn access_condition(trailer: &[u8], group: u8) -> u8 {
    let d1 = ((trailer[7] >> 4) & 0x0f) >> group;
    let d2 = (trailer[8] & 0x0f) >> group;
    let d3 = ((trailer[8] >> 4) & 0x0f) >> group;
    ((d1 & 1) << 2) | ((d2 & 1) << 1) | (d3 & 1)
}

fn add_finding(
    findings: &mut Vec<AclFinding>,
    kind: &str,
    severity: &str,
    sector: u8,
    block: Option<u16>,
) {
    if findings
        .iter()
        .any(|finding| finding.kind == kind && finding.sector == sector && finding.block == block)
    {
        return;
    }
    findings.push(AclFinding {
        kind: kind.to_string(),
        severity: severity.to_string(),
        sector,
        block,
    });
}

/// Audit MIFARE Classic dump access conditions.
/// Returns None for sizes that are not MIFARE Classic Mini/1K/2K/4K.
pub fn audit(bytes: &[u8]) -> Option<DumpAcl> {
    let sectors = sector_count(bytes.len())?;

    let mut all_findings: Vec<AclFinding> = Vec::new();
    let mut result: Vec<SectorAcl> = Vec::with_capacity(usize::from(sectors));

    for sector in 0..sectors {
        let blocks = blocks_per_sector(sector);
        let first = first_block_of_sector(sector);
        let trailer_block = first + u16::from(blocks) - 1;
        let trailer_start = usize::from(trailer_block) * 16;
        let trailer = &bytes[trailer_start..trailer_start + 16];
        let key_a = hex(&trailer[0..6]);
        let key_b = hex(&trailer[10..16]);
        let access = hex(&trailer[6..9]);
        let valid = valid_access_conditions(trailer);
        let trailer_cond = access_condition(trailer, 3);
        let mut data_conds: Vec<u8> = Vec::with_capacity(usize::from(blocks) - 1);
        let mut findings: Vec<AclFinding> = Vec::new();
        let mut has_value_block = false;

        if !valid {
            add_finding(&mut findings, "invalid", "bad", sector, Some(trailer_block));
        }
        if DEFAULT_KEYS.contains(&key_a.as_str()) || DEFAULT_KEYS.contains(&key_b.as_str()) {
            add_finding(&mut findings, "defaultKeys", "warn", sector, None);
        }
        if access == "FF0780" {
            add_finding(&mut findings, "transport", "warn", sector, None);
        }
        if trailer_cond <= 2 {
            add_finding(
                &mut findings,
                "keyBReadable",
                "warn",
                sector,
                Some(trailer_block),
            );
        }
        if trailer_cond == 2 || trailer_cond == 6 || trailer_cond == 7 {
            add_finding(
                &mut findings,
                "readOnly",
                "info",
                sector,
                Some(trailer_block),
            );
        }

        for index in 0..(u16::from(blocks) - 1) {
            let group = if blocks == 4 {
                index as u8
            } else {
                (index / 5) as u8
            };
            let cond = access_condition(trailer, group);
            data_conds.push(cond);
            let block = first + index;
            if cond == 7 {
                add_finding(&mut findings, "noAccess", "warn", sector, Some(block));
            } else if cond == 3 || cond == 5 {
                add_finding(&mut findings, "keyBOnly", "info", sector, Some(block));
            }
            if cond == 2 || cond == 5 {
                add_finding(&mut findings, "readOnly", "info", sector, Some(block));
            }
            if cond == 0 || cond == 1 || cond == 6 {
                has_value_block = true;
            }
        }

        if has_value_block {
            add_finding(&mut findings, "valueBlock", "info", sector, None);
        }

        all_findings.extend(findings.iter().cloned());
        result.push(SectorAcl {
            sector,
            trailer_block,
            blocks,
            key_a,
            key_b,
            access,
            trailer_cond,
            data_conds,
            findings,
        });
    }

    let mut counts = AclCounts {
        info: 0,
        warn: 0,
        bad: 0,
    };
    for finding in &all_findings {
        match finding.severity.as_str() {
            "info" => counts.info += 1,
            "warn" => counts.warn += 1,
            "bad" => counts.bad += 1,
            _ => {}
        }
    }

    Some(DumpAcl {
        sectors: result,
        findings: all_findings,
        counts,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRANSPORT_TRAILER: [u8; 16] = [
        0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x07, 0x80, 0x69, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
        0xFF,
    ];

    fn dump_with_trailers(trailer: [u8; 16]) -> Vec<u8> {
        let mut bytes = vec![0u8; 1024];
        for sector in 0..16u16 {
            let trailer_block = sector * 4 + 3;
            let start = usize::from(trailer_block) * 16;
            bytes[start..start + 16].copy_from_slice(&trailer);
        }
        bytes
    }

    fn has_finding(sector: &SectorAcl, kind: &str) -> bool {
        sector.findings.iter().any(|finding| finding.kind == kind)
    }

    #[test]
    fn audits_transport_config_dump() {
        let bytes = dump_with_trailers(TRANSPORT_TRAILER);
        let acl = audit(&bytes).expect("1024-byte dump should be auditable");

        assert_eq!(acl.sectors.len(), 16);
        assert_eq!(acl.counts.info, 16);
        assert_eq!(acl.counts.warn, 48);
        assert_eq!(acl.counts.bad, 0);

        let sector0 = &acl.sectors[0];
        assert!(has_finding(sector0, "defaultKeys"));
        assert!(has_finding(sector0, "transport"));
        assert!(has_finding(sector0, "keyBReadable"));
        assert!(has_finding(sector0, "valueBlock"));
    }

    #[test]
    fn audits_dump_with_non_default_keys() {
        let mut trailer = TRANSPORT_TRAILER;
        trailer[0..6].copy_from_slice(&[0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5]);
        trailer[10..16].copy_from_slice(&[0xB0, 0xB1, 0xB2, 0xB3, 0xB4, 0xB5]);
        let bytes = dump_with_trailers(trailer);
        let acl = audit(&bytes).expect("1024-byte dump should be auditable");

        assert_eq!(acl.sectors.len(), 16);
        assert_eq!(acl.counts.warn, 32);
        assert_eq!(acl.counts.info, 16);
        assert_eq!(acl.counts.bad, 0);

        let sector0 = &acl.sectors[0];
        assert!(!has_finding(sector0, "defaultKeys"));
        assert!(has_finding(sector0, "transport"));
        assert!(has_finding(sector0, "keyBReadable"));
    }

    #[test]
    fn rejects_unsupported_sizes() {
        assert!(audit(&vec![0u8; 192]).is_none());
    }
}
