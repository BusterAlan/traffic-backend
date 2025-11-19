// server.js - Backend API con Express.js
const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
const app = express();
require("dotenv").config();

// Middlewares
app.use(cors());
app.use(express.json());

// Configuración de la base de datos
const db = mysql.createPool({
  host: process.env.HOST,
  user: process.env.USER_DB,
  password: process.env.PASSWORD_DB,
  database: process.env.DATABASE_NAME,
  port: process.env.PORT_DB,
  waitForConnections: true,
  connectionLimit: 10
}).promise();

// ============ ENDPOINTS DE CONFIGURACIÓN ============

// Obtener configuración actual
app.get('/api/config', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM semaforo_config ORDER BY id DESC LIMIT 1');
    res.json(rows[0] || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Actualizar configuración
app.put('/api/config', async (req, res) => {
  try {
    const { 
      tiempo_verde_autos, 
      tiempo_rojo_autos, 
      tiempo_verde_peatones, 
      tiempo_rojo_peatones,
      tiempo_maximo_peatones,
      umbral_peatones
    } = req.body;

    await db.query(
      `UPDATE semaforo_config SET 
       tiempo_verde_autos = ?, 
       tiempo_rojo_autos = ?, 
       tiempo_verde_peatones = ?,
       tiempo_rojo_peatones = ?,
       tiempo_maximo_peatones = ?,
       umbral_peatones = ?
       WHERE id = 1`,
      [tiempo_verde_autos, tiempo_rojo_autos, tiempo_verde_peatones, 
       tiempo_rojo_peatones, tiempo_maximo_peatones, umbral_peatones]
    );

    res.json({ message: 'Configuración actualizada exitosamente' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ ENDPOINTS DE ESTADO ACTUAL ============

// Obtener estado actual de los semáforos
app.get('/api/estado', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM sesion_actual WHERE id = 1');
    res.json(rows[0] || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Actualizar número de peatones esperando
app.post('/api/peatones', async (req, res) => {
  try {
    const { numero_peatones } = req.body;
    
    // Actualizar sesión actual
    await db.query(
      'UPDATE sesion_actual SET peatones_esperando = ? WHERE id = 1',
      [numero_peatones]
    );

    // Obtener configuración
    const [config] = await db.query('SELECT umbral_peatones FROM semaforo_config WHERE id = 1');
    const umbral = config[0].umbral_peatones;

    // Si hay más de X peatones, activar automáticamente
    if (numero_peatones >= umbral) {
      await cambiarSemaforo('ROJO', 'VERDE', true);
      res.json({ 
        message: 'Semáforo activado automáticamente',
        activacion_automatica: true 
      });
    } else {
      res.json({ 
        message: 'Número de peatones actualizado',
        activacion_automatica: false 
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cambiar estado del semáforo manualmente
app.post('/api/cambiar-semaforo', async (req, res) => {
  try {
    const { semaforo_autos, semaforo_peatones } = req.body;
    await cambiarSemaforo(semaforo_autos, semaforo_peatones, false);
    res.json({ message: 'Semáforo cambiado exitosamente' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Función auxiliar para cambiar semáforo
async function cambiarSemaforo(autos, peatones, automatico) {
  await db.query(
    'UPDATE sesion_actual SET semaforo_autos = ?, semaforo_peatones = ? WHERE id = 1',
    [autos, peatones]
  );

  await db.query(
    'INSERT INTO estados_semaforo (semaforo_autos, semaforo_peatones, razon) VALUES (?, ?, ?)',
    [autos, peatones, automatico ? 'Activación automática' : 'Cambio manual']
  );

  // Si los peatones cruzan, registrar el cruce
  if (peatones === 'VERDE') {
    const [sesion] = await db.query('SELECT peatones_esperando FROM sesion_actual WHERE id = 1');
    await db.query(
      'INSERT INTO cruces_peatones (numero_peatones, activacion_automatica) VALUES (?, ?)',
      [sesion[0].peatones_esperando, automatico]
    );
    
    // Reset contador de peatones
    await db.query('UPDATE sesion_actual SET peatones_esperando = 0 WHERE id = 1');
  }
}

// ============ ENDPOINTS DE ESTADÍSTICAS ============

// Obtener historial de cruces (para histogramas)
app.get('/api/historial', async (req, res) => {
  try {
    const { periodo = '24h' } = req.query;
    
    let query;
    if (periodo === '24h') {
      query = `
        SELECT DATE_FORMAT(timestamp, '%Y-%m-%d %H:00:00') as periodo,
               COUNT(*) as total_cruces,
               SUM(numero_peatones) as total_peatones
        FROM cruces_peatones
        WHERE timestamp >= NOW() - INTERVAL 24 HOUR
        GROUP BY DATE_FORMAT(timestamp, '%Y-%m-%d %H:00:00')
        ORDER BY periodo ASC
      `;
    } else if (periodo === '7d') {
      query = `
        SELECT DATE(timestamp) as periodo,
               COUNT(*) as total_cruces,
               SUM(numero_peatones) as total_peatones
        FROM cruces_peatones
        WHERE timestamp >= NOW() - INTERVAL 7 DAY
        GROUP BY DATE(timestamp)
        ORDER BY periodo ASC
      `;
    } else {
      query = `
        SELECT DATE(timestamp) as periodo,
               COUNT(*) as total_cruces,
               SUM(numero_peatones) as total_peatones
        FROM cruces_peatones
        WHERE timestamp >= NOW() - INTERVAL 30 DAY
        GROUP BY DATE(timestamp)
        ORDER BY periodo ASC
      `;
    }

    const [rows] = await db.query(query);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Obtener estadísticas generales
app.get('/api/estadisticas', async (req, res) => {
  try {
    const [stats] = await db.query(`
      SELECT 
        COUNT(*) as total_cruces,
        SUM(numero_peatones) as total_peatones,
        AVG(numero_peatones) as promedio_peatones,
        SUM(CASE WHEN activacion_automatica = TRUE THEN 1 ELSE 0 END) as activaciones_automaticas
      FROM cruces_peatones
      WHERE DATE(timestamp) = CURDATE()
    `);

    res.json(stats[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============ INICIAR SERVIDOR ============
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`🚦 Servidor corriendo en http://localhost:${PORT}`);
  console.log(`📊 Dashboard: Conectar frontend al puerto ${PORT}`);
});
