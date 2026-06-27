// const express = require('express');
// const { Pool } = require('pg');
// require('dotenv').config();

// const app = express();
// app.use(express.json());

// // Enable serving public resources relative to framework runtime positioning
// app.use(express.static('public'));

// const pool = new Pool({
//   connectionString: process.env.DATABASE_URL,
//   ssl: { rejectUnauthorized: false }
// });

// // TEST DATABASE CONNECTION SANITY HOOK
// app.get('/api/health', async (req, res) => {
//   try {
//     const result = await pool.query('SELECT NOW()');
//     res.status(200).json({ status: 'healthy', timestamp: result.rows[0].now });
//   } catch (err) {
//     res.status(500).json({ status: 'unhealthy', error: err.message });
//   }
// });

// // POST /api/trips - LOG TELEMETRY AND EXTRACT DISPATCHED ORDERS
// app.post('/api/trips', async (req, res) => {
//   const { vehicle_id, driver_id, start_time, end_time, start_odometer, end_odometer, route_details, fuel_liters, cost_per_liter } = req.body;

//   if (!vehicle_id || !driver_id || !start_odometer || !end_odometer) {
//     return res.status(400).json({ error: 'Missing critical relational telemetry payload elements' });
//   }

//   const client = await pool.connect();
//   try {
//     await client.query('BEGIN');

//     // 1. Log Trip Event Record (Fails if end_odometer < start_odometer)
//     const tripQuery = `
//       INSERT INTO trips (vehicle_id, driver_id, start_time, end_time, start_odometer, end_odometer, route_details)
//       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING trip_id;
//     `;
//     const tripRes = await client.query(tripQuery, [vehicle_id, driver_id, start_time, end_time, start_odometer, end_odometer, route_details]);
//     const tripId = tripRes.rows[0].trip_id;

//     // 2. Conditionally insert fuel data if provided
//     if (fuel_liters && cost_per_liter) {
//       const fuelQuery = `
//         INSERT INTO fuel_logs (trip_id, vehicle_id, fill_date, fuel_liters, cost_per_liter, odometer_reading)
//         VALUES ($1, $2, $3, $4, $5, $6);
//       `;
//       await client.query(fuelQuery, [tripId, vehicle_id, new Date(end_time).toISOString().split('T')[0], fuel_liters, cost_per_liter, end_odometer]);
//     }

//     // Capture work orders opened by DB triggers in this transaction scope
//     const workOrdersRes = await client.query(
//       `SELECT work_order_id, vehicle_id, origin_type, priority, status, date_opened 
//        FROM maintenance_work_orders 
//        WHERE vehicle_id = $1 AND date_opened = CURRENT_DATE AND origin_type = 'Predictive'`,
//       [vehicle_id]
//     );

//     await client.query('COMMIT');
//     res.status(201).json({
//       message: 'Trip telemetry committed successfully',
//       trip_id: tripId,
//       triggered_work_orders: workOrdersRes.rows
//     });
//   } catch (err) {
//     await client.query('ROLLBACK');
//     res.status(500).json({ error: 'Transaction aborted due to fatal compilation engine error', detail: err.message });
//   } finally {
//     client.release();
//   }
// });

// // GET /api/fuel/efficiency/:vehicle_id - WINDOW FUNCTION DEVIATION ENGINE
// app.get('/api/fuel/efficiency/:vehicle_id', async (req, res) => {
//   const { vehicle_id } = req.params;
//   try {
//     const analyticQuery = `
//       WITH raw_calculations AS (
//         SELECT 
//           f.fuel_log_id,
//           f.fill_date,
//           f.odometer_reading,
//           f.fuel_liters,
//           LAG(f.odometer_reading, 1) OVER (ORDER BY f.odometer_reading ASC) as prev_odometer
//         FROM fuel_logs f
//         WHERE f.vehicle_id = $1
//       ),
//       efficiency_metrics AS (
//         SELECT 
//           fuel_log_id,
//           fill_date,
//           odometer_reading,
//           fuel_liters,
//           (odometer_reading - prev_odometer) as distance_traveled,
//           CASE 
//             WHEN (odometer_reading - prev_odometer) <= 0 THEN 0.00
//             ELSE ROUND(((odometer_reading - prev_odometer) / fuel_liters)::numeric, 2)
//           END as fuel_efficiency
//         FROM raw_calculations
//       ),
//       rolling_analytics AS (
//         SELECT 
//           *,
//           ROUND(AVG(fuel_efficiency) OVER (
//             ORDER BY odometer_reading ASC 
//             ROWS BETWEEN 4 PRECEDING AND CURRENT ROW
//           )::numeric, 2) as five_period_rolling_avg,
//           ROUND(AVG(fuel_efficiency) OVER (
//             ORDER BY odometer_reading ASC
//             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
//           )::numeric, 2) as baseline_historical_avg
//         FROM efficiency_metrics
//         WHERE distance_traveled IS NOT NULL
//       )
//       SELECT 
//         *,
//         CASE 
//           WHEN fuel_efficiency < (baseline_historical_avg * 0.85) THEN TRUE 
//           ELSE FALSE 
//         END as critical_efficiency_drop
//       FROM rolling_analytics
//       ORDER BY odometer_reading DESC;
//     `;
//     const result = await pool.query(analyticQuery, [vehicle_id]);
//     res.status(200).json(result.rows);
//   } catch (err) {
//     res.status(500).json({ error: 'Failed to extract rolling analytics data', detail: err.message });
//   }
// });

// // GET /api/fleet/summary - CRITICAL MAINTENANCE PRIORITY MATRIX
// app.get('/api/fleet/summary', async (req, res) => {
//   try {
//     const summaryQuery = `
//       SELECT 
//         v.vehicle_id,
//         v.license_plate,
//         v.make,
//         v.model,
//         v.current_odometer,
//         v.status AS vehicle_status,
//         COUNT(CASE WHEN mwo.status = 'Open' THEN 1 END) as open_work_orders,
//         COALESCE(MAX(
//           CASE 
//             WHEN mwo.status = 'Open' AND mwo.priority = 'Critical' THEN 3
//             WHEN mwo.status = 'Open' AND mwo.priority = 'Urgent' THEN 2
//             WHEN mwo.status = 'Open' AND mwo.priority = 'Routine' THEN 1
//             ELSE 0
//           END
//         ), 0) as priority_weight
//       FROM vehicles v
//       LEFT JOIN maintenance_work_orders mwo ON v.vehicle_id = mwo.vehicle_id
//       GROUP BY v.vehicle_id
//       ORDER BY priority_weight DESC, open_work_orders DESC, v.current_odometer DESC;
//     `;
//     const result = await pool.query(summaryQuery);
//     res.status(200).json(result.rows);
//   } catch (err) {
//     res.status(500).json({ error: 'Failed to query core layout summary structures', detail: err.message });
//   }
// });

// // GET /api/ppm/calendar - SCHEDULE EXTRACTION COMPLIANCE INTERFACE
// app.get('/api/ppm/calendar', async (req, res) => {
//   try {
//     const calendarQuery = `
//       SELECT 
//         p.ppm_id,
//         v.license_plate,
//         v.make,
//         v.model,
//         p.service_type,
//         p.interval_km,
//         p.interval_days,
//         (v.current_odometer - p.last_performed_odometer) as km_since_last,
//         (CURRENT_DATE - p.last_performed_date) as days_since_last,
//         CASE 
//           WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days) THEN 'OVERDUE'
//           WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km - 1000) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days - 7) THEN 'DUE_WITHIN_7_DAYS'
//           ELSE 'COMPLIANT'
//         END as compliance_status
//       FROM ppm_schedule p
//       JOIN vehicles v ON p.vehicle_id = v.vehicle_id
//       ORDER BY 
//         CASE 
//           WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days) THEN 1
//           WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km - 1000) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days - 7) THEN 2
//           ELSE 3
//         END ASC;
//     `;
//     const result = await pool.query(calendarQuery);
//     res.status(200).json(result.rows);
//   } catch (err) {
//     res.status(500).json({ error: 'Failed to access structural schedule calendars', detail: err.message });
//   }
// });

// // EXPOSE COMPATIBILITY MIDDLEWARE ROUTING SCHEMES FOR MONOLITHIC DEPLOYMENT PIPELINES
// module.exports = app;

// const PORT = process.env.PORT || 3000;
// if (process.env.NODE_ENV !== 'production') {
//   app.listen(PORT, () => console.log(`TransPak Core Pipeline executing on port ${PORT}`));
// }
// // GET /api/vehicles - DROPDOWN KI SELECTION KE LIYE
// app.get('/api/vehicles', async (req, res) => {
//   try {
//     const result = await pool.query('SELECT vehicle_id, license_plate, make, model FROM vehicles ORDER BY license_plate ASC');
//     res.status(200).json(result.rows);
//   } catch (err) {
//     res.status(500).json({ error: err.message });
//   }
// });

// // GET /api/drivers - DROPDOWN KI SELECTION KE LIYE
// app.get('/api/drivers', async (req, res) => {
//   try {
//     const result = await pool.query("SELECT driver_id, first_name, last_name, employee_id FROM drivers WHERE status = 'Available'");
//     res.status(200).json(result.rows);
//   } catch (err) {
//     res.status(500).json({ error: err.message });
//   }
// });

// // POST /api/ppm_schedule - NAYA PPM INTERVAL SUBMIT YA EDIT KARNE KE LIYE
// app.post('/api/ppm_schedule', async (req, res) => {
//   const { vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date } = req.body;
//   try {
//     const query = `
//       INSERT INTO ppm_schedule (vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date)
//       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ppm_id;
//     `;
//     const result = await pool.query(query, [vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date]);
//     res.status(210).json({ message: 'PPM Schedule configurations successfully saved', ppm_id: result.rows[0].ppm_id });
//   } catch (err) {
//     res.status(500).json({ error: err.message });
//   }
// });
const express = require('express');
const { Pool } = require('pg');
require('dotenv').config();

const app = express();
app.use(express.json());

// Enable serving public resources relative to framework runtime positioning
app.use(express.static('public'));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// TEST DATABASE CONNECTION SANITY HOOK
app.get('/api/health', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW()');
    res.status(200).json({ status: 'healthy', timestamp: result.rows[0].now });
  } catch (err) {
    res.status(500).json({ status: 'unhealthy', error: err.message });
  }
});

// POST /api/trips - LOG TELEMETRY AND EXTRACT DISPATCHED ORDERS
app.post('/api/trips', async (req, res) => {
  const { vehicle_id, driver_id, start_time, end_time, start_odometer, end_odometer, route_details, fuel_liters, cost_per_liter } = req.body;

  if (!vehicle_id || !driver_id || !start_odometer || !end_odometer) {
    return res.status(400).json({ error: 'Missing critical relational telemetry payload elements' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Log Trip Event Record (Fails if end_odometer < start_odometer)
    const tripQuery = `
      INSERT INTO trips (vehicle_id, driver_id, start_time, end_time, start_odometer, end_odometer, route_details)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING trip_id;
    `;
    const tripRes = await client.query(tripQuery, [vehicle_id, driver_id, start_time, end_time, start_odometer, end_odometer, route_details]);
    const tripId = tripRes.rows[0].trip_id;

    // 2. Conditionally insert fuel data if provided
    if (fuel_liters && cost_per_liter) {
      const fuelQuery = `
        INSERT INTO fuel_logs (trip_id, vehicle_id, fill_date, fuel_liters, cost_per_liter, odometer_reading)
        VALUES ($1, $2, $3, $4, $5, $6);
      `;
      await client.query(fuelQuery, [tripId, vehicle_id, new Date(end_time).toISOString().split('T')[0], fuel_liters, cost_per_liter, end_odometer]);
    }

    // 3. FIX: Sync the latest terminal odometer parameter back to the vehicles catalog
    const updateVehicleOdoQuery = `
      UPDATE vehicles 
      SET current_odometer = $1 
      WHERE vehicle_id = $2;
    `;
    await client.query(updateVehicleOdoQuery, [end_odometer, vehicle_id]);

    // Capture work orders opened by DB triggers in this transaction scope
    const workOrdersRes = await client.query(
      `SELECT work_order_id, vehicle_id, origin_type, priority, status, date_opened 
       FROM maintenance_work_orders 
       WHERE vehicle_id = $1 AND date_opened = CURRENT_DATE AND origin_type = 'Predictive'`,
      [vehicle_id]
    );

    await client.query('COMMIT');
    res.status(201).json({
      message: 'Trip telemetry committed successfully',
      trip_id: tripId,
      triggered_work_orders: workOrdersRes.rows
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: 'Transaction aborted due to fatal compilation engine error', detail: err.message });
  } finally {
    client.release();
  }
});

// GET /api/fuel/efficiency/:vehicle_id - WINDOW FUNCTION DEVIATION ENGINE
app.get('/api/fuel/efficiency/:vehicle_id', async (req, res) => {
  const { vehicle_id } = req.params;
  try {
    const analyticQuery = `
      WITH raw_calculations AS (
        SELECT 
          f.fuel_log_id,
          f.fill_date,
          f.odometer_reading,
          f.fuel_liters,
          LAG(f.odometer_reading, 1) OVER (ORDER BY f.odometer_reading ASC) as prev_odometer
        FROM fuel_logs f
        WHERE f.vehicle_id = $1
      ),
      efficiency_metrics AS (
        SELECT 
          fuel_log_id,
          fill_date,
          odometer_reading,
          fuel_liters,
          (odometer_reading - prev_odometer) as distance_traveled,
          CASE 
            WHEN (odometer_reading - prev_odometer) <= 0 THEN 0.00
            ELSE ROUND(((odometer_reading - prev_odometer) / fuel_liters)::numeric, 2)
          END as fuel_efficiency
        FROM raw_calculations
      ),
      rolling_analytics AS (
        SELECT 
          *,
          ROUND(AVG(fuel_efficiency) OVER (
            ORDER BY odometer_reading ASC 
            ROWS BETWEEN 4 PRECEDING AND CURRENT ROW
          )::numeric, 2) as five_period_rolling_avg,
          ROUND(AVG(fuel_efficiency) OVER (
            ORDER BY odometer_reading ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          )::numeric, 2) as baseline_historical_avg
        FROM efficiency_metrics
        WHERE distance_traveled IS NOT NULL
      )
      SELECT 
        *,
        CASE 
          WHEN fuel_efficiency < (baseline_historical_avg * 0.85) THEN TRUE 
          ELSE FALSE 
        END as critical_efficiency_drop
      FROM rolling_analytics
      ORDER BY odometer_reading DESC;
    `;
    const result = await pool.query(analyticQuery, [vehicle_id]);
    res.status(200).json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to extract rolling analytics data', detail: err.message });
  }
});

// GET /api/fleet/summary - CRITICAL MAINTENANCE PRIORITY MATRIX
app.get('/api/fleet/summary', async (req, res) => {
  try {
    const summaryQuery = `
      SELECT 
        v.vehicle_id,
        v.license_plate,
        v.make,
        v.model,
        v.current_odometer,
        v.status,
        COUNT(CASE WHEN mwo.status = 'Open' THEN 1 END) as open_orders,
        COALESCE(MAX(
          CASE 
            WHEN mwo.status = 'Open' AND mwo.priority = 'Critical' THEN 3
            WHEN mwo.status = 'Open' AND mwo.priority = 'Urgent' THEN 2
            WHEN mwo.status = 'Open' AND mwo.priority = 'Routine' THEN 1
            ELSE 0
          END
        ), 0) as priority_weight
      FROM vehicles v
      LEFT JOIN maintenance_work_orders mwo ON v.vehicle_id = mwo.vehicle_id
      GROUP BY v.vehicle_id
      ORDER BY priority_weight DESC, open_orders DESC, v.current_odometer DESC;
    `;
    const result = await pool.query(summaryQuery);
    res.status(200).json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to query core layout summary structures', detail: err.message });
  }
});

// ALIAS ENDPOINT FOR DASHBOARD COMPATIBILITY
app.get('/api/fleet', async (req, res) => {
  try {
    const summaryQuery = `
      SELECT 
        v.vehicle_id,
        v.license_plate,
        v.make,
        v.model,
        v.current_odometer,
        v.status,
        COUNT(CASE WHEN mwo.status = 'Open' THEN 1 END) as open_orders
      FROM vehicles v
      LEFT JOIN maintenance_work_orders mwo ON v.vehicle_id = mwo.vehicle_id
      GROUP BY v.vehicle_id
      ORDER BY v.license_plate ASC;
    `;
    const result = await pool.query(summaryQuery);
    res.status(200).json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/ppm/calendar - SCHEDULE EXTRACTION COMPLIANCE INTERFACE
app.get('/api/ppm/calendar', async (req, res) => {
  try {
    const calendarQuery = `
      SELECT 
        p.ppm_id,
        v.vehicle_id,
        v.license_plate,
        v.make,
        v.model,
        p.service_type,
        p.interval_km,
        p.interval_days,
        (v.current_odometer - p.last_performed_odometer) as km_since_last,
        (CURRENT_DATE - p.last_performed_date) as days_since_last,
        CASE 
          WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days) THEN 'OVERDUE'
          WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km - 1000) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days - 7) THEN 'DUE_WITHIN_7_DAYS'
          ELSE 'COMPLIANT'
        END as compliance_status
      FROM ppm_schedule p
      JOIN vehicles v ON p.vehicle_id = v.vehicle_id
      ORDER BY 
        CASE 
          WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days) THEN 1
          WHEN (v.current_odometer - p.last_performed_odometer >= p.interval_km - 1000) OR (CURRENT_DATE - p.last_performed_date >= p.interval_days - 7) THEN 2
          ELSE 3
        END ASC;
    `;
    const result = await pool.query(calendarQuery);
    res.status(200).json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to access structural schedule calendars', detail: err.message });
  }
});

// GET /api/vehicles - DROPDOWN KI SELECTION KE LIYE
app.get('/api/vehicles', async (req, res) => {
  try {
    const result = await pool.query('SELECT vehicle_id, license_plate, make, model FROM vehicles ORDER BY license_plate ASC');
    res.status(200).json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/drivers - DROPDOWN KI SELECTION KE LIYE
app.get('/api/drivers', async (req, res) => {
  try {
    const result = await pool.query("SELECT driver_id, first_name, last_name, employee_id FROM drivers WHERE status = 'Available'");
    res.status(200).json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ppm_schedule - NAYA PPM INTERVAL SUBMIT YA EDIT KARNE KE LIYE
app.post('/api/ppm_schedule', async (req, res) => {
  const { vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date } = req.body;
  try {
    const query = `
      INSERT INTO ppm_schedule (vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING ppm_id;
    `;
    const result = await pool.query(query, [vehicle_id, service_type, interval_km, interval_days, last_performed_odometer, last_performed_date]);
    res.status(210).json({ message: 'PPM Schedule configurations successfully saved', ppm_id: result.rows[0].ppm_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// EXPOSE COMPATIBILITY MIDDLEWARE ROUTING SCHEMES FOR MONOLITHIC DEPLOYMENT PIPELINES
module.exports = app;

const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => console.log(`TransPak Core Pipeline executing on port ${PORT}`));
}

// ==========================================
// ADVANCED FEATURE: REAL GROK AI FUEL ANALYTICS ENGINE
// ==========================================
app.get('/api/analytics/grok-insights/:vehicle_id', async (req, res) => {
  const { vehicle_id } = req.params;

  try {
    // 1. Fetch live telemetry from Neon DB
    const vehicleRes = await pool.query('SELECT license_plate, make, model, current_odometer FROM vehicles WHERE vehicle_id = $1', [vehicle_id]);
    const tripsRes = await pool.query('SELECT start_odometer, end_odometer, route_details FROM trips WHERE vehicle_id = $1 ORDER BY start_time DESC LIMIT 5', [vehicle_id]);
    const fuelRes = await pool.query('SELECT fill_date, fuel_liters, cost_per_liter FROM fuel_logs WHERE vehicle_id = $1 ORDER BY fill_date DESC LIMIT 5', [vehicle_id]);

    if (vehicleRes.rows.length === 0) {
      return res.status(404).json({ error: 'Asset parameters not found' });
    }

    const vehicle = vehicleRes.rows[0];
    
    // Math logic for prompt context
    let totalKm = 0;
    tripsRes.rows.forEach(t => totalKm += (t.end_odometer - t.start_odometer));
    
    let totalFuel = 0;
    fuelRes.rows.forEach(f => totalFuel += parseFloat(f.fuel_liters));
    
    const efficiency = totalFuel > 0 ? (totalKm / totalFuel).toFixed(2) : 0;

    // 2. LIVE CALL TO GROK AI ENGINE (xAI API)
    let aiRecommendation = "";
    
    if (process.env.XAI_API_KEY) {
      try {
        const response = await fetch("https://api.x.ai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/center",
            "Authorization": `Bearer ${process.env.XAI_API_KEY}`
          },
          body: JSON.stringify({
            model: "grok-beta",
            messages: [
              {
                role: "system",
                content: "You are an expert fleet maintenance AI. Provide short, executive 2-3 sentence technical diagnosis in English mixed with slight technical Roman Urdu if helpful. Focus strictly on fleet telemetry optimization."
              },
              {
                role: "user",
                content: `Analyze this asset: Vehicle ${vehicle.make} ${vehicle.model} (${vehicle.license_plate}). Total distance tracked in last logs: ${totalKm} KM, Total fuel disbursed: ${totalFuel} Liters. Current efficiency is calculated at ${efficiency} KM/L. Standard expected baseline is 6-8 KM/L. Provide immediate recommendations.`
              }
            ],
            temperature: 0.3
          })
        });

        const grokData = await response.json();
        if (grokData.choices && grokData.choices[0]) {
          aiRecommendation = grokData.choices[0].message.content;
        } else {
          throw new Error("Invalid response format from xAI structure");
        }
      } catch (apiErr) {
        console.error("Grok API call failed, falling back to local heuristic routing:", apiErr);
        aiRecommendation = `[Fallback Insight] Asset ${vehicle.license_plate} exhibits an efficiency of ${efficiency} KM/L. Please check token lifecycle or API subscription status in your .env configuration. Ensure connection optimization.`;
      }
    } else {
      // If no API key, use fallback mathematical heuristics instantly
      aiRecommendation = `[Heuristic Mode] Engine running at ${efficiency} KM/L. System detected standard variance parameters. Provide a valid XAI_API_KEY in the environment matrix to initiate deep neural diagnostics.`;
    }

    res.status(200).json({
      vehicle_id,
      asset: `${vehicle.make} ${vehicle.model} (${vehicle.license_plate})`,
      metrics: {
        total_tracked_kilometers: totalKm,
        total_fuel_disbursed: totalFuel,
        calculated_efficiency: `${efficiency} KM/L`
      },
      grok_analysis_insight: aiRecommendation,
      engine_status: process.env.XAI_API_KEY ? "Live Connected" : "Local Heuristic Active"
    });

  } catch (err) {
    console.error("Grok Engine analysis failure:", err);
    res.status(500).json({ error: 'AI parsing lifecycle exception', detail: err.message });
  }
});