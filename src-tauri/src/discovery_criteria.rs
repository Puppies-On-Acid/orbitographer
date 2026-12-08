//! Threshold metadata shared with the preference editor. Journal eligibility
//! and measurement extraction stay native and independent of preferences.
use rusqlite::types::Value;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::LazyLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Threshold {
    key: String,
    facet: String,
    default_value: f64,
    min: f64,
    max: f64,
    scale: f64,
    operator: Operator,
}

#[derive(Deserialize)]
enum Operator {
    #[serde(rename = ">=")]
    Minimum,
    #[serde(rename = "<=")]
    Maximum,
    #[serde(rename = "<")]
    Below,
}

impl Operator {
    fn sql(&self) -> &'static str {
        match self {
            Self::Minimum => ">=",
            Self::Maximum => "<=",
            Self::Below => "<",
        }
    }

    fn admits(&self, measured: f64, bound: f64) -> bool {
        match self {
            Self::Minimum => measured >= bound,
            Self::Maximum => measured <= bound,
            Self::Below => measured < bound,
        }
    }
}

static THRESHOLDS: LazyLock<BTreeMap<String, Vec<Threshold>>> = LazyLock::new(|| {
    let rows: Vec<Threshold> = serde_json::from_str(include_str!("../../src/domain/discoveryThresholds.json"))
        .expect("valid bundled discovery criteria");
    let mut facets = BTreeMap::new();
    for row in rows {
        facets.entry(row.facet.clone()).or_insert_with(Vec::new).push(row);
    }
    facets
});

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(transparent)]
pub struct Overrides(BTreeMap<String, f64>);

impl Overrides {
    pub fn validate(&self) -> Result<(), String> {
        for (key, value) in &self.0 {
            let range = THRESHOLDS.values().flatten().find(|row| row.key == *key);
            if !range.is_some_and(|row| (row.min..=row.max).contains(value)) {
                return Err(format!("Invalid discovery threshold: {key}"));
            }
        }
        Ok(())
    }

    fn customized(&self, rows: &[Threshold]) -> bool {
        rows.iter().any(|row| self.0.get(&row.key).is_some_and(|value| *value != row.default_value))
    }

    pub fn affects(&self, facets: Option<&[String]>) -> bool {
        THRESHOLDS.iter().any(|(facet, rows)| facets.is_none_or(|items| items.contains(facet)) && self.customized(rows))
    }

    /// Both Contents selection/explanations and system discoveries read the
    /// same rows. Unchanged criteria retain their existing fast facet index.
    pub fn rows_sql(&self, facets: Option<&[String]>, address_filter: &str, values: &mut Vec<Value>) -> String {
        let mut selections = Vec::new();
        let mut replaced = Vec::new();
        // SQLite may otherwise scan a broad galaxy-wide value range to
        // explain a single system or the handful on a returned page.
        let index = if address_filter.is_empty() {
            "discovery_measurement_range"
        } else {
            "sqlite_autoindex_discovery_measurements_1"
        };
        for (facet, rows) in THRESHOLDS.iter() {
            if facets.is_some_and(|items| !items.contains(facet)) || !self.customized(rows) {
                continue;
            }
            replaced.push(facet);
            let mut predicate = format!("facet='{facet}'");
            for (index, row) in rows.iter().enumerate() {
                values.push((self.0.get(&row.key).unwrap_or(&row.default_value) * row.scale).into());
                predicate.push_str(&format!(" AND value{}{}?{}", index + 1, row.operator.sql(), values.len()));
            }
            selections.push(format!(
                "SELECT system_address,body_id,facet FROM discovery_measurements INDEXED BY {index}
                 WHERE {predicate}{address_filter}"
            ));
        }
        let base = if let Some(facets) = facets {
            let slots = facets
                .iter()
                .filter(|facet| !replaced.contains(facet))
                .map(|facet| {
                    values.push(facet.clone().into());
                    format!("?{}", values.len())
                })
                .collect::<Vec<_>>();
            (!slots.is_empty()).then(|| format!("facet IN ({})", slots.join(",")))
        } else {
            let mut predicate = "facet LIKE 'discovery:%'".to_owned();
            for facet in replaced {
                predicate.push_str(&format!(" AND facet<>'{facet}'"));
            }
            Some(predicate)
        };
        if let Some(predicate) = base {
            selections.push(format!(
                "SELECT system_address,body_id,facet FROM body_facets WHERE {predicate}{address_filter}"
            ));
        }
        selections.join(" UNION ALL ")
    }
}

pub(crate) fn default_accepts(facet: &str, values: &[f64]) -> bool {
    let thresholds = &THRESHOLDS[facet];
    assert_eq!(thresholds.len(), values.len(), "measurements for {facet}");
    thresholds.iter().zip(values).all(|(row, measured)| row.operator.admits(*measured, row.default_value * row.scale))
}

pub(crate) fn default_direct_predicate(facet: &str, expression: &str) -> String {
    let row = &THRESHOLDS[facet][0];
    format!("({expression}) {} {}", row.operator.sql(), row.default_value * row.scale)
}

#[cfg(test)]
pub(crate) fn default_index_differences(conn: &rusqlite::Connection) -> Vec<(String, i64, i64)> {
    let mut differences = Vec::new();
    for (facet, rows) in THRESHOLDS.iter() {
        let mut measured = "SELECT system_address,body_id FROM discovery_measurements WHERE facet=?1".to_owned();
        for (index, row) in rows.iter().enumerate() {
            measured.push_str(&format!(
                " AND value{}{}{}",
                index + 1,
                row.operator.sql(),
                row.default_value * row.scale
            ));
        }
        let cached = "SELECT system_address,body_id FROM body_facets WHERE facet=?1";
        let (missing, additional): (i64, i64) = conn
            .query_row(
                &format!(
                    "SELECT (SELECT COUNT(*) FROM ({cached} EXCEPT {measured})),
                             (SELECT COUNT(*) FROM ({measured} EXCEPT {cached}))"
                ),
                [facet],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        if missing != 0 || additional != 0 {
            differences.push((facet.clone(), missing, additional));
        }
    }
    differences
}
