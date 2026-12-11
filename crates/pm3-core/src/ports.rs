use serialport::SerialPortType;

use crate::models::PortInfo;

pub fn list_ports() -> Vec<PortInfo> {
    let Ok(ports) = serialport::available_ports() else {
        return Vec::new();
    };

    ports
        .into_iter()
        .map(|port| match port.port_type {
            SerialPortType::UsbPort(info) => PortInfo {
                name: port.port_name,
                description: info
                    .product
                    .clone()
                    .or_else(|| info.manufacturer.clone())
                    .unwrap_or_else(|| "USB serial device".into()),
                vid: Some(info.vid),
                pid: Some(info.pid),
                serial_number: info.serial_number,
                manufacturer: info.manufacturer,
                product: info.product,
            },
            SerialPortType::PciPort => PortInfo {
                name: port.port_name,
                description: "PCI serial port".into(),
                vid: None,
                pid: None,
                serial_number: None,
                manufacturer: None,
                product: None,
            },
            SerialPortType::BluetoothPort => PortInfo {
                name: port.port_name,
                description: "Bluetooth serial port".into(),
                vid: None,
                pid: None,
                serial_number: None,
                manufacturer: None,
                product: None,
            },
            SerialPortType::Unknown => PortInfo {
                name: port.port_name,
                description: "Serial port".into(),
                vid: None,
                pid: None,
                serial_number: None,
                manufacturer: None,
                product: None,
            },
        })
        .collect()
}
