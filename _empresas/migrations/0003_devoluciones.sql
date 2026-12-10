CREATE TABLE emp_paquetes_devoluciones (
 orden TEXT PRIMARY KEY REFERENCES emp_paquetes(id), medio TEXT NOT NULL, referencia TEXT NOT NULL,
 creado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(medio,referencia)
);
CREATE TRIGGER emp_paquete_devolucion AFTER INSERT ON emp_paquetes_devoluciones BEGIN
 UPDATE emp_paquetes SET referencia=NEW.referencia WHERE id=NEW.orden AND estado='pendiente';
 INSERT INTO emp_avisos(creado,tipo,texto,correo)
 SELECT CURRENT_TIMESTAMP,'paquete_devolucion',comercio || ' · ' || id || ' · Cobro recibido ARS 10.000. Resolver devolución.','panel'
 FROM emp_paquetes WHERE id=NEW.orden;
END;
