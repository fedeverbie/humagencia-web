CREATE TABLE emp_paquetes (
 id TEXT PRIMARY KEY, comercio TEXT NOT NULL, perfiles TEXT NOT NULL CHECK(json_valid(perfiles) AND json_array_length(perfiles) BETWEEN 1 AND 3),
 medio TEXT NOT NULL CHECK(medio IN ('mercadopago','transferencia')), destino TEXT NOT NULL,
 precio INTEGER NOT NULL DEFAULT 10000 CHECK(precio=10000), estado TEXT NOT NULL DEFAULT 'pendiente' CHECK(estado IN ('pendiente','acreditada')),
 referencia TEXT, creado TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(comercio,perfiles), UNIQUE(medio,referencia)
);
CREATE TRIGGER emp_paquete_creado AFTER INSERT ON emp_paquetes BEGIN
 INSERT INTO emp_avisos(creado,tipo,texto,correo) VALUES(CURRENT_TIMESTAMP,'paquete_creado',NEW.comercio || ' · ' || NEW.id || ' · pendiente','panel');
END;
CREATE TRIGGER emp_paquete_acreditado AFTER UPDATE OF estado ON emp_paquetes WHEN NEW.estado='acreditada' AND OLD.estado='pendiente' BEGIN
 INSERT INTO emp_avisos(creado,tipo,texto,correo) VALUES(CURRENT_TIMESTAMP,'paquete_acreditado',NEW.comercio || ' · ' || NEW.id || ' · ARS 10.000','panel');
END;
