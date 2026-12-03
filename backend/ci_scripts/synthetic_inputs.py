"""Series and cost values of our own for the example fixtures that used third-party data.

Each function gives the same values for the same arguments, so a builder that uses it
writes the same file each time. The values have the shape and scale of real data and
come from no data set.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

# technology, parameter, value, unit: the columns of PyPSA/technology-data's cost table.
COSTS: list[tuple[str, str, float, str]] = [
    ("CO2 storage tank", "FOM", 1.0, "%/year"),
    ("CO2 storage tank", "investment", 3000.0, "EUR/t_CO2"),
    ("CO2 storage tank", "lifetime", 25.0, "years"),
    ("General liquid hydrocarbon storage (crude)", "FOM", 5.0, "%/year"),
    ("General liquid hydrocarbon storage (crude)", "investment", 150.0, "EUR/m^3"),
    ("General liquid hydrocarbon storage (crude)", "lifetime", 30.0, "years"),
    ("OCGT", "FOM", 2.0, "%/year"),
    ("OCGT", "VOM", 5.0, "EUR/MWh"),
    ("OCGT", "efficiency", 0.4, "per unit"),
    ("OCGT", "investment", 550.0, "EUR/kW"),
    ("OCGT", "lifetime", 25.0, "years"),
    ("battery inverter", "FOM", 0.5, "%/year"),
    ("battery inverter", "efficiency", 0.95, "per unit"),
    ("battery inverter", "investment", 200.0, "EUR/kW"),
    ("battery inverter", "lifetime", 15.0, "years"),
    ("battery storage", "investment", 180.0, "EUR/kWh"),
    ("battery storage", "lifetime", 20.0, "years"),
    ("direct air capture", "FOM", 5.0, "%/year"),
    ("direct air capture", "compression-electricity-input", 0.15, "MWh/tCO2"),
    ("direct air capture", "compression-heat-output", 0.2, "MWh/tCO2"),
    ("direct air capture", "electricity-input", 0.4, "MWh_el/t_CO2"),
    ("direct air capture", "heat-input", 1.5, "MWh_th/t_CO2"),
    ("direct air capture", "heat-output", 1.0, "MWh/tCO2"),
    ("direct air capture", "investment", 7000000.0, "EUR/(tCO2/h)"),
    ("direct air capture", "lifetime", 20.0, "years"),
    ("electrolysis", "FOM", 3.0, "%/year"),
    ("electrolysis", "efficiency", 0.65, "per unit"),
    ("electrolysis", "efficiency-heat", 0.2, "per unit"),
    ("electrolysis", "investment", 1500.0, "EUR/kW_e"),
    ("electrolysis", "lifetime", 25.0, "years"),
    ("hydrogen storage tank type 1 including compressor", "FOM", 1.0, "%/year"),
    ("hydrogen storage tank type 1 including compressor", "investment", 50.0, "EUR/kWh"),
    ("hydrogen storage tank type 1 including compressor", "lifetime", 30.0, "years"),
    ("hydrogen storage underground", "FOM", 0.0, "%/year"),
    ("hydrogen storage underground", "VOM", 0.0, "EUR/MWh"),
    ("hydrogen storage underground", "investment", 3.0, "EUR/kWh"),
    ("hydrogen storage underground", "lifetime", 100.0, "years"),
    ("methanolisation", "FOM", 3.0, "%/year"),
    ("methanolisation", "capture rate", 0.9, "per unit"),
    ("methanolisation", "carbondioxide-input", 0.25, "t_CO2/MWh_MeOH"),
    ("methanolisation", "electricity-input", 0.27, "MWh_e/MWh_MeOH"),
    ("methanolisation", "heat-output", 0.1, "MWh_th/MWh_MeOH"),
    ("methanolisation", "hydrogen-input", 1.15, "MWh_H2/MWh_MeOH"),
    ("methanolisation", "investment", 1300.0, "EUR/kW_MeOH"),
    ("methanolisation", "lifetime", 30.0, "years"),
    ("onwind", "FOM", 1.5, "%/year"),
    ("onwind", "VOM", 1.5, "EUR/MWh"),
    ("onwind", "investment", 1300.0, "EUR/kW"),
    ("onwind", "lifetime", 30.0, "years"),
    ("solar", "FOM", 2.0, "%/year"),
    ("solar", "VOM", 0.01, "EUR/MWhel"),
    ("solar", "investment", 600.0, "EUR/kW_e"),
    ("solar", "lifetime", 30.0, "years"),
]


def cost_table(technologies: list[str]) -> pd.DataFrame:
    table = pd.DataFrame(COSTS, columns=["technology", "parameter", "value", "unit"])
    return table[table["technology"].isin(technologies)].reset_index(drop=True)


def _season(times: pd.DatetimeIndex, southern: bool) -> np.ndarray:
    """1 at midsummer, -1 at midwinter."""
    midsummer = 355 if southern else 172
    return np.cos((times.dayofyear.to_numpy() - midsummer) / 365 * 2 * np.pi)


def _correlated_noise(length: int, persistence: float, seed: int) -> np.ndarray:
    """Noise with unit variance in which each value keeps `persistence` of the last."""
    shocks = np.random.default_rng(seed).standard_normal(length)
    noise = np.empty(length)
    noise[0] = shocks[0]
    scale = np.sqrt(1 - persistence**2)
    for i in range(1, length):
        noise[i] = persistence * noise[i - 1] + scale * shocks[i]
    return noise


def solar(times: pd.DatetimeIndex, seed: int, *, southern: bool = False) -> np.ndarray:
    """Capacity factor: zero at night, a midday peak, higher in summer, less on cloudy days."""
    hours = times.hour.to_numpy() + times.minute.to_numpy() / 60
    daylight = np.clip(np.sin((hours - 6) / 12 * np.pi), 0, None)
    seasonal = 0.55 + 0.25 * _season(times, southern)
    days = (times.normalize() - times[0].normalize()).days.to_numpy()
    clear = np.random.default_rng(seed).beta(4, 2, days.max() + 1)[days]
    return np.round(daylight * seasonal * clear, 4)


def wind(
    times: pd.DatetimeIndex, seed: int, *, level: float = 0.0, southern: bool = False
) -> np.ndarray:
    """Capacity factor: weather systems that last a few days, windier in winter.

    `level` moves the mean: 0 gives about 0.25, 1.5 about 0.5.
    """
    step_hours = (times[1] - times[0]).total_seconds() / 3600
    persistence = 0.97**step_hours
    weather = 1.4 * _correlated_noise(len(times), persistence, seed)
    logit = level - 1.3 - 0.4 * _season(times, southern) + weather
    return np.round(1 / (1 + np.exp(-logit)), 4)


def load(times: pd.DatetimeIndex, seed: int, *, mean: float, southern: bool = False) -> np.ndarray:
    """Electricity demand: an evening peak, lower at weekends and higher in winter."""
    hours = times.hour.to_numpy()
    daily = 0.12 * np.cos((hours - 18) / 24 * 2 * np.pi) + 0.06 * np.cos(
        (hours - 10) / 12 * 2 * np.pi
    )
    weekly = np.where(times.dayofweek.to_numpy() >= 5, -0.08, 0.02)
    seasonal = -0.1 * _season(times, southern)
    noise = 0.02 * _correlated_noise(len(times), 0.8, seed)
    return mean * (1 + daily + weekly + seasonal + noise)


def temperature(times: pd.DatetimeIndex, seed: int) -> np.ndarray:
    """Air temperature in degrees Celsius for a temperate northern climate."""
    hours = times.hour.to_numpy()
    seasonal = 10 + 9 * _season(times, southern=False)
    daily = 4 * np.cos((hours - 15) / 24 * 2 * np.pi)
    weather = 4 * _correlated_noise(len(times), 0.95, seed)
    return seasonal + daily + weather
