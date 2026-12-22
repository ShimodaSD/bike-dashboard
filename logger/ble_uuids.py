"""Bluetooth service and characteristic UUIDs the logger knows, and their names."""
import fec


def u16(x: int) -> str:
    return f"0000{x:04x}-0000-1000-8000-00805f9b34fb"


# Tacx trainers (Flow Smart, Neo, Flux ...) also carry ANT+ FE-C pages over a private
# Bluetooth service, next to the standard FTMS / Cycling Power ones (see fec.py).
TACX_FEC_SVC = fec.FEC_SVC
HR_SVC = u16(0x180D)

NAMES = {
    u16(0x1826): "Fitness Machine Service (FTMS)",
    u16(0x1818): "Cycling Power Service",
    u16(0x1816): "Cycling Speed and Cadence Service",
    u16(0x180D): "Heart Rate Service",
    u16(0x180A): "Device Information Service",
    u16(0x180F): "Battery Service",
    u16(0x1800): "Generic Access",
    u16(0x1801): "Generic Attribute",
    u16(0x2ACC): "Fitness Machine Feature",
    u16(0x2AD2): "Indoor Bike Data",
    u16(0x2AD3): "Training Status",
    u16(0x2AD4): "Supported Speed Range",
    u16(0x2AD5): "Supported Inclination Range",
    u16(0x2AD6): "Supported Resistance Level Range",
    u16(0x2AD8): "Supported Power Range",
    u16(0x2AD9): "Fitness Machine Control Point",
    u16(0x2ADA): "Fitness Machine Status",
    u16(0x2A63): "Cycling Power Measurement",
    u16(0x2A65): "Cycling Power Feature",
    u16(0x2A5D): "Sensor Location",
    u16(0x2A66): "Cycling Power Control Point",
    u16(0x2A5B): "CSC Measurement",
    u16(0x2A5C): "CSC Feature",
    u16(0x2A37): "Heart Rate Measurement",
    u16(0x2A19): "Battery Level",
    u16(0x2A29): "Manufacturer Name",
    u16(0x2A24): "Model Number",
    u16(0x2A25): "Serial Number",
    u16(0x2A26): "Firmware Revision",
    u16(0x2A27): "Hardware Revision",
    u16(0x2A28): "Software Revision",
    u16(0x2A00): "Device Name",
    TACX_FEC_SVC: "Tacx FE-C over BLE",
    fec.FEC_NOTIFY: "Tacx FE-C data",
    fec.FEC_WRITE: "Tacx FE-C command",
}


def uuid_name(uuid: str) -> str:
    return NAMES.get(uuid.lower(), "Unknown/Proprietary")
