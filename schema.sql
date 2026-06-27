-- Clean up existing objects if rewriting the schema
DROP TRIGGER IF EXISTS trigger_evaluate_maintenance ON trips;
DROP FUNCTION IF EXISTS evaluate_predictive_maintenance();
DROP TABLE IF EXISTS safety_incidents CASCADE;
DROP TABLE IF EXISTS parts_used CASCADE;
DROP TABLE IF EXISTS maintenance_jobs CASCADE;
DROP TABLE IF EXISTS maintenance_work_orders CASCADE;
DROP TABLE IF EXISTS fuel_logs CASCADE;
DROP TABLE IF EXISTS trips CASCADE;
DROP TABLE IF EXISTS ppm_schedule CASCADE;
DROP TABLE IF EXISTS drivers CASCADE;
DROP TABLE IF EXISTS vehicles CASCADE;

-- 1. VEHICLES TABLE
CREATE TABLE vehicles (
    vehicle_id SERIAL PRIMARY KEY,
    vin VARCHAR(17) UNIQUE NOT NULL,
    license_plate VARCHAR(15) UNIQUE NOT NULL,
    make VARCHAR(50) NOT NULL,
    model VARCHAR(50) NOT NULL,
    year INT NOT NULL,
    current_odometer INT NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Maintenance', 'Out of Service')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. DRIVERS TABLE
CREATE TABLE drivers (
    driver_id SERIAL PRIMARY KEY,
    employee_id VARCHAR(20) UNIQUE NOT NULL,
    first_name VARCHAR(50) NOT NULL,
    last_name VARCHAR(50) NOT NULL,
    license_number VARCHAR(30) UNIQUE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'On Trip', 'Suspended')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. PLANNED PREVENTATIVE MAINTENANCE SCHEDULE
CREATE TABLE ppm_schedule (
    ppm_id SERIAL PRIMARY KEY,
    vehicle_id INT REFERENCES vehicles(vehicle_id) ON DELETE CASCADE,
    service_type VARCHAR(100) NOT NULL,
    interval_km INT NOT NULL,
    interval_days INT NOT NULL,
    last_performed_odometer INT NOT NULL DEFAULT 0,
    last_performed_date DATE NOT NULL DEFAULT CURRENT_DATE
);

-- 4. TRIPS TABLE
CREATE TABLE trips (
    trip_id SERIAL PRIMARY KEY,
    vehicle_id INT REFERENCES vehicles(vehicle_id) ON DELETE CASCADE,
    driver_id INT REFERENCES drivers(driver_id) ON DELETE RESTRICT,
    start_time TIMESTAMP WITH TIME ZONE NOT NULL,
    end_time TIMESTAMP WITH TIME ZONE NOT NULL,
    start_odometer INT NOT NULL,
    end_odometer INT NOT NULL,
    route_details TEXT,
    CONSTRAINT chk_odometer_sequence CHECK (end_odometer >= start_odometer),
    CONSTRAINT chk_time_sequence CHECK (end_time >= start_time)
);

-- 5. FUEL LOGS TABLE
CREATE TABLE fuel_logs (
    fuel_log_id SERIAL PRIMARY KEY,
    trip_id INT REFERENCES trips(trip_id) ON DELETE CASCADE,
    vehicle_id INT REFERENCES vehicles(vehicle_id) ON DELETE CASCADE,
    fill_date DATE NOT NULL DEFAULT CURRENT_DATE,
    fuel_liters NUMERIC(7,2) NOT NULL CHECK (fuel_liters > 0),
    cost_per_liter NUMERIC(5,2) NOT NULL CHECK (cost_per_liter > 0),
    total_cost NUMERIC(10,2) GENERATED ALWAYS AS (fuel_liters * cost_per_liter) STORED,
    odometer_reading INT NOT NULL
);

-- 6. MAINTENANCE WORK ORDERS TABLE
CREATE TABLE maintenance_work_orders (
    work_order_id SERIAL PRIMARY KEY,
    vehicle_id INT REFERENCES vehicles(vehicle_id) ON DELETE CASCADE,
    ppm_id INT REFERENCES ppm_schedule(ppm_id) ON DELETE SET NULL,
    origin_type VARCHAR(20) NOT NULL CHECK (origin_type IN ('Predictive', 'Driver Reported', 'Breakdown')),
    priority VARCHAR(15) NOT NULL CHECK (priority IN ('Routine', 'Urgent', 'Critical')),
    status VARCHAR(20) NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In Progress', 'Completed', 'Cancelled')),
    date_opened DATE NOT NULL DEFAULT CURRENT_DATE,
    date_closed DATE
);

-- 7. MAINTENANCE JOBS TABLE
CREATE TABLE maintenance_jobs (
    job_id SERIAL PRIMARY KEY,
    work_order_id INT REFERENCES maintenance_work_orders(work_order_id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    labor_hours NUMERIC(5,2) NOT NULL DEFAULT 0.00
);

-- 8. PARTS USED TABLE (Enforcing historic transaction isolation)
CREATE TABLE parts_used (
    part_id SERIAL PRIMARY KEY,
    job_id INT REFERENCES maintenance_jobs(job_id) ON DELETE CASCADE,
    part_number VARCHAR(50) NOT NULL,
    part_name VARCHAR(100) NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    unit_price_at_issue NUMERIC(10,2) NOT NULL CHECK (unit_price_at_issue >= 0)
);

-- 9. SAFETY INCIDENTS TABLE
CREATE TABLE safety_incidents (
    incident_id SERIAL PRIMARY KEY,
    trip_id INT REFERENCES trips(trip_id) ON DELETE CASCADE,
    incident_severity VARCHAR(15) NOT NULL CHECK (incident_severity IN ('Minor', 'Major', 'Severe')),
    description TEXT NOT NULL,
    incident_timestamp TIMESTAMP WITH TIME ZONE NOT NULL
);

-- 10. PREDICTIVE DUAL INTERVAL ENGINE & IDEMPOTENCY TRIGGER
CREATE OR REPLACE FUNCTION evaluate_predictive_maintenance()
RETURNS TRIGGER AS $$
DECLARE
    rec RECORD;
    current_km INT;
    days_passed INT;
BEGIN
    -- Sync current vehicle overall odometer reading
    UPDATE vehicles 
    SET current_odometer = NEW.end_odometer 
    WHERE vehicle_id = NEW.vehicle_id
    RETURNING current_odometer INTO current_km;

    -- Loop through tracking configurations assigned to this asset profile
    FOR rec IN 
        SELECT ppm_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date
        FROM ppm_schedule
        WHERE vehicle_id = NEW.vehicle_id
    LOOP
        days_passed := CURRENT_DATE - rec.last_performed_date;

        -- Dual Interval Core Condition Evaluation Engine
        IF (current_km - rec.last_performed_odometer >= rec.interval_km) OR (days_passed >= rec.interval_days) THEN
            
            -- Idempotency protection check block inside active stream buffer execution
            IF NOT EXISTS (
                SELECT 1 
                FROM maintenance_work_orders 
                WHERE vehicle_id = NEW.vehicle_id 
                  AND ppm_id = rec.ppm_id 
                  AND status IN ('Open', 'In Progress')
            ) THEN
                INSERT INTO maintenance_work_orders (
                    vehicle_id, 
                    ppm_id, 
                    origin_type, 
                    priority, 
                    status, 
                    date_opened
                ) VALUES (
                    NEW.vehicle_id,
                    rec.ppm_id,
                    'Predictive',
                    'Critical',
                    'Open',
                    CURRENT_DATE
                );
            END IF;
        END IF;
    END LOOP;
    
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_evaluate_maintenance
AFTER INSERT ON trips
FOR EACH ROW
EXECUTE FUNCTION evaluate_predictive_maintenance();

-- SEED MOCK COMPLIANCE DATA FOR VERIFICATION
INSERT INTO vehicles (vin, license_plate, make, model, year, current_odometer, status) VALUES
('1V1K2345678901234', 'LEC-26-4011', 'Freightliner', 'Cascadia', 2022, 148000, 'Active'),
('1V1K2345678901235', 'LEC-26-9022', 'Volvo', 'VNL 860', 2023, 85000, 'Active'),
('1V1K2345678901236', 'LEC-26-1144', 'Peterbilt', '579', 2021, 210000, 'Maintenance');

INSERT INTO drivers (employee_id, first_name, last_name, license_number, status) VALUES
('EMP-101', 'Arsalan', 'Khan', 'PK-LIC-99812', 'Available'),
('EMP-102', 'Zubair', 'Ahmed', 'PK-LIC-11234', 'Available');

INSERT INTO ppm_schedule (vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date) VALUES
(1, 'Heavy Engine Tuning & Oil Change', 15000, 180, 140000, '2026-01-10'),
(2, 'Brake Caliper Pads & Pneumatics Calibration', 20000, 365, 66000, '2025-07-20'),
(3, 'Transmission System Diagnostic Flushing', 40000, 365, 175000, '2025-05-15');