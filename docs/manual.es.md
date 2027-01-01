# Regesta · manual de uso

Tu archivo genealógico, buscable y descrito. Corre en tu propio servidor y
**nunca toca tus ficheros originales**: solo los lee.

> The English version of this manual is [manual.md](manual.md).

La aplicación habla español o inglés. Elige el del navegador; para cambiarlo,
el desplegable **Idioma** está en la pantalla de inicio, encima de los últimos
documentos. Lo que se
exporta (los nombres de los ficheros y de las columnas) y los mensajes de la
terminal están siempre en inglés.

---

## Índice

1. [Lo primero: las tres reglas](#lo-primero-las-tres-reglas)
2. [Pantalla de inicio](#pantalla-de-inicio)
3. [Buscar](#buscar)
4. [El explorador lateral](#el-explorador-lateral)
5. [El visor de documentos](#el-visor-de-documentos)
6. [Leer manuscritos difíciles](#leer-manuscritos-difíciles)
7. [Marcar una partida dentro del folio](#marcar-una-partida-dentro-del-folio)
8. [El cuadro de clasificación](#el-cuadro-de-clasificación)
9. [Describir un documento](#describir-un-documento)
10. [Etiquetas](#etiquetas)
11. [Revisar las fichas propuestas](#revisar-las-fichas-propuestas)
12. [Qué falta por encontrar](#qué-falta-por-encontrar)
13. [Mapa](#mapa)
14. [Duplicados](#duplicados)
15. [Lugares y procedencias](#lugares-y-procedencias)
16. [Gramps](#gramps)
17. [Añadir documentos nuevos](#añadir-documentos-nuevos)
18. [Cambiar la carpeta indexada](#cambiar-la-carpeta-indexada)
19. [Copias de seguridad](#copias-de-seguridad)
20. [Ajustes](#ajustes)
21. [Atajos de teclado](#atajos-de-teclado)
22. [Si algo va mal](#si-algo-va-mal)

---

## Lo primero: las tres reglas

**1. Tus documentos no se tocan.** La carpeta se monta en modo solo lectura.
Regesta no mueve, no renombra y no borra nada. No es una promesa del
programa: es el sistema operativo quien se lo impide.

**2. Gramps no se modifica.** Regesta copia tu árbol y consulta la copia.
Puedes tener Gramps abierto a la vez sin ningún riesgo.

**3. Lo que describes es tuyo.** Todo tu trabajo se puede volcar a CSV y texto
plano, que se leen sin Regesta.

---

## Pantalla de inicio

**El recorrido.** **Hacer el recorrido**, en Ajustes (y, antes de la primera lectura, en el aviso de Inicio), recorre las partes principales
señalando cada una en la pantalla real: la búsqueda, las pantallas, tu carpeta, el cuadro, la
revisión, el visor, las citas, las personas, el mapa y Ajustes. Con documentos indexados pasa por tu
propio archivo; sin nada indexado enseña solo lo que no los necesita y avisa de que el resto
llega cuando se haya leído una carpeta. Las flechas avanzan y retroceden, y Esc sale. Antes de
la primera lectura, Inicio te recuerda comprobar en Ajustes el idioma de tus nombres de archivo.

**Probarlo antes.** `npm run demo` arranca un archivo de documentos inventados, con su propia
base de datos y marcado como tal en Inicio, para que mires con calma antes de usar Regesta
con tus documentos.

Lo primero que ves al abrir `http://tu-nas:8080`.

| Bloque | Para qué |
|---|---|
| **Carpeta indexada** | Qué carpeta se está leyendo y cuántos documentos hay |
| **Vigilancia** | Si detecta automáticamente lo nuevo, y cuándo fue el último cambio |
| **Árbol de Gramps** | Conectarlo o refrescar su copia |
| **Cifras** | Total de documentos, años cubiertos, fichas por revisar, duplicados |
| **Por tipo de acto** | Bautismos, matrimonios, defunciones… Pulsa uno para filtrar |
| **Por formato** | Imágenes, PDF, texto, Word. Pulsa uno para filtrar |
| **Copia legible** | Exportar lo que has descrito, y cuándo se hizo la última copia |
| **Idioma** | Español o inglés |
| **Documentos destacados** | Los mejor catalogados, para entrar directo |

---

## Buscar

La caja de arriba busca **en dos sitios a la vez**: lo que se sabe de cada
documento (el nombre del fichero, su ficha, lo que hayas anotado de sus partidas,
transcripciones incluidas, y las personas enlazadas) y el texto que hay dentro.
Siempre busca en todo el archivo, sin los filtros que hubiera puestos.

### Lo que puedes escribir

| Escribes | Encuentra |
|---|---|
| `isabel` | También los que dicen «Ysabel» |
| `burlo` | También «Burló» — los acentos dan igual |
| `fernandez` | También «Fernández» |
| `escribano` | Documentos que contienen esa palabra **dentro** |
| `"ante mi dicho escribano"` | Esa frase exacta, literal |
| `1750` | Lo que está fechado ese año |
| `maría garcía` | Los que contienen ambas palabras, en cualquier orden: también «María Antonia García» |
| `ECHE%RRIA` | `%` es cualquier número de letras, o ninguna: «ECHEVERRIA» y «ECHEBARRIA»; `OLA%ZABAL`, «OLAZABAL» y «OLAIZABAL» |
| `GONZAL?Z` | `?` es una sola letra: «GONZALEZ», pero no «GONZALES» |
| `GARCIA -MATRIMONIO` | Los de García, salvo los que digan «matrimonio» en el nombre, la ficha o el texto |
| `PADRON O CENSO` | Los que tienen una u otra (también `OR` o `\|`); las demás palabras siguen siendo obligatorias |

`*` y `_` sirven igual que `%` y `?`. Bajo los filtros, la lista dice qué palabras
ha encontrado cada patrón: así ves además qué grafías hay en tu archivo. Los
operadores se combinan: `ECHE%RRIA -matrimonio` busca todas las grafías del
apellido, sin sus matrimonios. Para excluir una
frase, ponla entre comillas: `-"ante mi"`.

> **Las grafías antiguas se resuelven solas.** `YSABEL`/`ISABEL`,
> `JUSEPA`/`JOSEFA`, `XIMENO`/`JIMENO`, `DEL GROSSO`/`DEL GROSO`. No hace falta
> que aciertes con la ortografía del escribano.

### Los filtros

Sobre la lista de resultados:

- **Tipo** — bautismos, matrimonios, defunciones… o libros, recortes, fotografías
- **Formato** — imágenes, PDF, texto, Word
- **Años** — desde uno, hasta otro o entre los dos
- **Por página** — 30, 60, 120, 240 o *todos*. Se recuerda entre sesiones

**Se combinan** entre sí, con lo que hayas buscado y con lo que pulses en el
explorador lateral: por ejemplo, los matrimonios de una carpeta entre 1750 y
1800 que lleven una etiqueta.

Los que están puestos se ven debajo del número de documentos. Pulsa uno para
quitarlo, o **Quitar todos** para quitarlos todos.

> Dentro de un documento largo, las palabras que busques tienen que estar cerca
> unas de otras: en un libro entero salen todos los nombres en algún sitio.

### La vista previa

Pasa el ratón por encima de una miniatura sin pulsar. Te muestra lo que no cabe
en la tarjeta: el nombre completo, el segundo cónyuge, de qué carpeta viene, el
tamaño, si hay copias idénticas en otro sitio, y —si es un texto o un Word— las
primeras líneas de su contenido.

Si has buscado algo, la vista previa enseña **el fragmento donde aparece**, con
la palabra resaltada.

---

## El explorador lateral

El panel de la izquierda recorre el archivo de cinco formas. Pulsa una rama para
ver lo que contiene.

**Carpetas** — tu estructura real del NAS. El número es acumulado: incluye lo
que hay en las subcarpetas.

**Tipos** — bautismos, matrimonios, defunciones… y dentro, por siglo; también lo
que no es un acto (libros, recortes de prensa, fotografías).

**Lugares** — las parroquias y localidades escritas en las fichas.

**Personas** — las que están enlazadas con documentos.

**Etiquetas** — tus propias marcas.

### Manejarlo

- Pulsar una rama **filtra la lista**; pulsarla otra vez quita el filtro. Mientras
  miras una lista, las ramas de distintas pestañas se suman
- La **flecha ▶** abre y cierra una rama sin cambiar la búsqueda
- Pasa el ratón por un nombre largo y verás el completo
- **Arrastra el borde derecho** para ensancharlo (o flechas ← → con el teclado;
  doble clic lo devuelve a su ancho original)
- La **flecha ‹** de arriba lo pliega; la pestaña **›** lo devuelve. También la
  tecla **E**

---

## El visor de documentos

El botón **Atrás** del navegador cierra el documento y vuelve a la lista, y la
dirección de cada pantalla se puede recargar o guardar en marcadores.

Pulsa cualquier miniatura.

| Formato | Qué hace |
|---|---|
| Imágenes (también TIFF) | Zoom, arrastre y herramientas de lectura |
| PDF | Todas sus páginas seguidas, con zoom |
| Texto | Se muestra con los acentos correctos |
| Word (.docx) | Se convierte conservando párrafos, listas y tablas |
| Páginas web (.html, .htm) | Se muestran sin ejecutar scripts ni cargar nada de internet; su texto se puede buscar, también dentro del documento con `F` |
| Otros | Ofrece descargar el original |

### Moverte

- **Arrastra** con el ratón para recorrer la imagen (el cursor es una mano)
- **Rueda** para acercar y alejar sobre el punto que señalas
- **Doble clic** alterna entre folio completo y tamaño original
- **← →** pasan al documento anterior y siguiente de la lista
- **‹** (arriba a la izquierda) vuelve al documento del que viniste

### Buscar dentro del documento

Pulsa **Buscar** o la tecla **F**. Escribe, y **Intro** te lleva de una
coincidencia a la siguiente.

Sirven los mismos operadores que en el buscador: `OLA%ZABAL` resalta
«Olazabal» y «Olaizabal», `GONZAL?Z` una letra cualquiera, y `JUAN O PEDRO`
cualquiera de los dos. Los comodines piden la palabra entera: `GAR%A` no se
queda en un trozo de «Garzas». Una palabra excluida (`-palabra`) no tiene nada
que resaltar dentro de un documento, así que se pasa por alto. Sin operadores,
se busca el texto tal cual lo escribes, espacios incluidos.

> Si llegaste desde una búsqueda, el visor se abre **ya en la primera
> coincidencia**, con el término puesto. No tienes que buscarlo otra vez.

---

## Leer manuscritos difíciles

Pulsa **Ajustes** (o la tecla **A**) con una imagen abierta.

### El atajo que resuelve el 90 % de los casos

El botón **Lectura** (tecla **L**) aplica de golpe: escala de grises, contraste
alto y negativo. En un folio con tinta desvaída sobre papel amarillento, la
tinta clara sobre fondo oscuro se lee mucho mejor.

### Los controles

| Control | Cuándo usarlo |
|---|---|
| **Contraste** | Tinta pálida sobre papel claro |
| **Luminosidad** | Foto demasiado oscura o quemada |
| **Saturación** | Quitar la dominante de color de la iluminación |
| **Sepia** | Suavizar un escaneo demasiado frío |
| **Nitidez** | Realzar los trazos finos |
| **Umbral** | Deja solo tinta y papel, en blanco y negro puro |
| **Negativo** | Invierte: tinta clara sobre fondo oscuro |
| **Grises** | Quita el color del papel |
| **↺ ↻** | Girar folios escaneados de lado |
| **⇋** | Espejo, para leer tinta traspasada del reverso |

> **Sobre el umbral:** calcula un corte distinto para cada zona de la imagen,
> así que funciona aunque media página esté en sombra. Tarda un par de segundos
> porque analiza la imagen entera.

Los ajustes **se reinician con cada documento**, para que un contraste extremo
útil en un folio no estropee la lectura del siguiente. La tecla **R** los
restaura.

---

## Marcar una partida dentro del folio

Un folio suele contener cinco o seis partidas. Pulsa **Marcar partida** (tecla
**M**) y dibuja un rectángulo sobre la que te interesa. Se abre un panel para
describirla.

La marca se queda ahí: la próxima vez que abras el documento no tendrás que
buscar esa partida otra vez. Para volver a su panel, pulsa en la etiqueta del
recuadro.

### Qué se anota de cada partida

| Campo | Qué poner |
|---|---|
| **Tipo de acto** | Bautismo, matrimonio, defunción… |
| **Fecha** y **Folio** | Los de esa partida, no los del documento entero |
| **Lugar** | Ver más abajo: se normaliza solo |
| **Resumen** y **Transcripción** | De esa partida en concreto |

Todo se guarda solo al dejar de escribir.

### Quién sale en la partida

Debajo, en **Quién sale aquí**, se anota a cada persona con **qué papel** tuvo
y **con qué certeza** lo sabes.

Escribe el nombre y elige el papel —protagonista, padre, madrina, testigo…— y la
certeza:

| Certeza | Cuándo |
|---|---|
| **Segura** | El documento lo dice con claridad |
| **Probable** | Encaja, pero no está escrito |
| **Dudosa** | Es una hipótesis de trabajo |

Las probables y las dudosas se ven **con fondo distinto**, para que una
conjetura no acabe leyéndose como un hecho dentro de cinco años.

> **Si la persona está en tu árbol de Gramps**, elígela de las sugerencias: el
> vínculo queda enlazado a su identificador. Si no lo está —un padrino, un
> testigo que no vas a meter en el árbol—, escribe el nombre y se guarda solo
> aquí. No hace falta ensuciar Gramps para anotar a un testigo.

Si escribes un nombre que ya está en tu archivo con otra grafía, se unen solos
y te avisa: «Isabel Jimeno» se reconoce como la «Ysabel Ximeno» que anotaste
en otra partida. La grafía del documento se guarda como variante, así que no se
pierde cómo lo escribió el escribano.

### Lugares

El campo **Lugar** sugiere los que ya has usado. Si escribes uno nuevo, se crea
solo; si escribes uno que ya existe con otras mayúsculas o tildes, se reconoce
y no se duplica.

Para unir dos que son el mismo («Ayora» y «Villa de Ayora»), o corregir uno, ve a
[Lugares y procedencias](#lugares-y-procedencias).

---

## El cuadro de clasificación

Pestaña **Cuadro**, en la barra de arriba.

Se sembró a partir de tus carpetas del NAS, pero **es tuyo a partir de ahí**:
puedes crear los fondos y series que tenga de verdad tu archivo, aunque no se
parezcan a cómo están las carpetas en el disco.

| Qué | Cómo |
|---|---|
| Crear un fondo | Botón **+ Fondo nuevo**, arriba |
| Crear algo dentro | Selecciona una unidad y pulsa **+ Unidad dentro** |
| Describirla | Se abre su ficha a la derecha; se guarda sola |
| Moverla | Desplegable **Depende de**, al final de la ficha |
| Colgar documentos | Márcalos en cualquier lista, pulsa **Editar los seleccionados** y elige **Lugar en el cuadro**. Para uno solo, también está al final de su ficha |
| Ver lo que cuelga | Botón **Ver sus N documentos** |
| Limpiar las vacías | Botón **Borrar N unidades vacías**, arriba (sale cuando las hay sin documentos ni descripción) |

La ficha sigue **ISAD(G)**: título, nivel, signatura, fechas extremas, volumen,
productor, alcance y contenido, y —plegados— historia institucional, acceso,
soporte y conservación.

Una unidad que salió de una carpeta sigue recibiendo los ficheros nuevos de esa
carpeta, aunque la renombres o la cambies de sitio en el cuadro. Si renombras o
reorganizas carpetas en el disco, las unidades que salieron de ellas y que no
hayas tocado en el cuadro desaparecen solas al quedarse vacías.

> **Borrar una unidad no borra ningún documento.** Lo que colgaba de ella,
> documentos y unidades, sube al nivel de arriba. Te lo dice antes de hacerlo.

Los niveles van de fondo a unidad documental, y al crear algo dentro se propone
el que suele tocar: dentro de un fondo, una sección; dentro de una sección, una
serie.

---

## Describir un documento

La ficha junto al documento muestra lo que se sabe de él. Pulsa **Editar** para
cambiarlo y **Listo** para volver a leer. Cada campo **se guarda solo** al dejar
de escribir (verás «Guardado»).

El tipo de acto y la fecha que escribas sustituyen a lo leído del nombre del
fichero en todas partes: la ficha, el explorador, los filtros y la ordenación.
El fichero no se renombra.

Los campos vienen **ya rellenos** con lo que se dedujo del nombre del fichero,
así que normalmente solo tienes que corregir.

| Campo | Qué poner |
|---|---|
| **Título** | Para un libro, un censo… Sustituye a las personas en la tarjeta |
| **Tipo** | Bautismo, matrimonio, defunción… o, si no es un acto, libro, fotografía… |
| **Personas** | Como figuran en el documento, separadas por `·` |
| **Fecha** | `1802`, `1802-05` o `1802-05-14` — lo que sepas |
| **Fecha final** | Si abarca un periodo. El explorador y los siglos usan la primera fecha |
| **Lugar** | Parroquia o localidad |
| **Folio** | `45v` |
| **Resumen** | De qué trata, en una línea |
| **Transcripción** | El texto literal, si lo has transcrito |

Plegado en **Contexto y conservación**: productor, signatura original, soporte
y estado de conservación.

No todo es un acto. En **Otros documentos**, el tipo ofrece *Fotografía*,
*Libro*, *Artículo o revista*, *Recorte de prensa*, *Trabajo de investigación*,
*Carta* y *Otro documento*. Al elegir uno, el documento sale de la revisión como
«no es un acto» y su nombre de fichero deja de tomarse por las personas. Después
puedes vaciar **Personas**, o escribir quién sale en una fotografía, sin que eso
lo convierta en acto. Para marcar muchos de una vez, filtra por formato o por
carpeta, selecciónalos y dales el tipo en **Editar documentos**.

> Lo que escribes **entra en la búsqueda**. Un resumen o una transcripción son
> justo lo que querrás encontrar más adelante.

### Procedencia

El desplegable **Procedencia** registra de dónde salió el documento: qué
archivo, qué visita. Puedes crear una nueva desde ahí mismo.

Para ponérsela a una carpeta entera, que suele venir de una sola visita: pulsa la
carpeta en el explorador, marca un documento, **Seleccionar esta página**, **Editar
los seleccionados** y elige **Procedencia**. El archivo, la fecha de consulta y lo
demás se rellenan en [Lugares y procedencias](#lugares-y-procedencias).

Es el dato que se pierde si no se anota en el momento: dentro de cinco años no
recordarás si aquel PDF vino de FamilySearch o del Archivo Diocesano.

### Citar un documento

**Citar**, junto a **Editar** en la ficha, da la referencia del documento lista para
pegar en un informe o en Gramps. Se construye con la ficha tal como está en ese
momento: archivo y ruta de clasificación, signatura, folio, título y fecha, la
dirección de la procedencia si la tiene, y la fecha de consulta (la de la
procedencia; la de hoy, si no tiene).

Dos formatos, que se recuerdan de una vez a otra:

- **Gramps** da la fuente y el *volumen/página* por separado, con botones para
  copiar cada uno, porque Gramps los pide en campos distintos, y la fecha en la
  forma que Gramps lee. Un periodo de años no va en el campo de fecha y se deja
  en la nota.
- **Texto libre** es una nota a pie de página: dónde está, qué es y cuándo,
  terminando con la consulta.

La cita sale en el idioma de la interfaz. No se inventa nada: lo que la ficha no
tiene se omite, y debajo del texto se dice qué falta para que no tomes una cita
incompleta por completa.

---

## Etiquetas

Marcas tuyas para organizar el trabajo: «revisado», «pedir copia en el
archivo», «rama materna»…

**Crearlas:** en el explorador, pestaña *Etiquetas*, escribe el nombre y pulsa
**+**. O desde la ficha de un documento con el botón **+**, que la crea y la
aplica de una vez.

**Ponerlas y quitarlas:** en la ficha del documento, pulsando la etiqueta.

**Filtrar:** pulsa una etiqueta en el explorador. Para combinar varias, marca sus
casillas: salen solo los documentos que las tienen **todas**.

**Borrarlas:** pasa el ratón sobre la etiqueta en el explorador y pulsa el aspa.
Te dirá a cuántos documentos afecta. Los documentos no se borran.

---

## Revisar las fichas propuestas

Pestaña **Revisar**. Al indexar, Regesta lee el nombre de cada fichero y
propone una ficha. La mayoría son correctas, así que revisarlas es sobre todo
confirmar.

En un censo o padrón, lo que sigue al tipo es el **lugar**, no una persona:
`CENSO VALVERDE 1827 - CUARTEL 4º` propone el lugar *VALVERDE - CUARTEL 4º*.
Si tras el año viene un nombre (`CENSO TORREMOLAR 1881 ROQUE VALDIVIA SALCEDO`),
ese sí se propone como persona. Un título largo
(`PADRON DE RIQUEZA DE VALVERDE, CON NOTA DE…`) no se ofrece ni como
lugar ni como personas, y queda para revisar a mano.

Tras el año, separado por una coma, puede venir dónde está la partida:
`BAUTISMO TOMAS VIDAL ROCA 1632, VALVERDE - SAN JUAN` propone el lugar
*VALVERDE - SAN JUAN*. El libro y el folio que se citen (`LM 1681-1702`,
`F. 73r`) no se toman por personas, y los años de un libro no son la fecha de la
partida.

Lo que no es un nombre se deja fuera de las personas: las notas entre
paréntesis (`(ANTIGUA)`), los tratamientos (`D.`, `DOÑA`), las palabras que
describen el documento (`FIRMA`, `SOBRESEIMIENTO EXPEDIENTE`) y la página
(`PAG 6`). Tampoco se proponen personas en los títulos de libros y artículos
(`Catálogo de la Biblioteca…`, `GUIA ARCHIVO…`) ni en tus propias notas de texto sin
tipo (`CONVERSACION CON PIERO LANZONI.txt`). Un fichero del que no se lee ni
tipo, ni nombre, ni lugar (`Mi pueblo.jpg`, una foto con un número de cámara,
una nota con solo una fecha), no entra en la cola. Lo describes a mano cuando
quieras.

Verás el documento a la izquierda y la ficha propuesta a la derecha:

| Tecla | Acción |
|---|---|
| **Intro** | Aceptar la ficha tal cual |
| **C** | Corregir — abre el visor con el formulario |
| **N** | No es un acto: después, un número dice qué es |
| **→** | Saltar sin decidir |
| **V** | Ver el documento completo |

Tras pulsar **N**, un número dice qué es el documento: **1** Fotografía,
**2** Libro, **3** Artículo o revista, **4** Recorte de prensa, **5** Trabajo de
investigación, **6** Carta, **7** Otro documento; **Esc** lo deja como estaba. Su
nombre de fichero pasa a ser el título, salvo que sea uno puesto por una cámara o
un escáner (`IMG_2034`), y **Deshacer** quita las dos cosas.

La cola va **de lo más fiable a lo más dudoso**, así que confirmarás muchas
seguidas antes de llegar a las que exigen pensar. Las que saltes vuelven a salir
cuando llegues al final de la cola y empieces otra vez.

> **Atajo:** el botón **«Aceptar todas las fiables de golpe»** valida de una vez
> todas las bien leídas. Podrás corregir cualquiera después.

---

## Qué falta por encontrar

Pestaña **Qué falta**. Cruza tu árbol de Gramps con los documentos que tienes y
te dice **qué hechos no tienen ningún papel que los respalde**.

Es la única pantalla que no mira lo que ya tienes sino lo que falta: un plan de
trabajo para la próxima visita al archivo.

La lista va **por lugares**, porque cada visita es a un archivo: abre uno para ver
qué buscar allí. Pulsa un tipo de acto, arriba, para ver solo los de ese tipo.

Cada línea dice de quién, qué acto y qué año. El botón **Buscar en el archivo** lo busca entre
tus documentos, por si ya lo tienes indexado sin enlazar.

**Descargar como CSV** guarda la lista como hoja de cálculo, para llevártela.

**Requiere Gramps conectado y documentos enlazados a personas.** Cuantos más
enlaces, más útil.

> No se listan los hechos de los últimos 25 años: los archivos aplican plazos
> de reserva y esas partidas no se pueden pedir todavía.

---

## Mapa

Pestaña **Mapa**. Lo que los documentos conectan. Requiere el árbol de Gramps:
busca a sus personas en los nombres de tus archivos, en sus fichas y en su texto.

Primero se abre **Dónde mirar**, con lo que quizá merezca tu atención:

- **Aparecen juntos, y el árbol no dice por qué**: personas que coinciden en los
  mismos documentos más de una vez, algunas sin parentesco cercano en el árbol. Un
  padrino o un testigo a menudo es familia. Lo que clasifiques como trabajo de
  investigación, libro o artículo no cuenta: tus notas los juntan porque lo hiciste tú.
- **Documentos que nombran a tu familia y no están enlazados con nadie.**
- **Donde el árbol no los sitúa**: alguien a quien se nombra en un documento de un
  lugar donde el árbol no tiene nada suyo.

Cada línea es un hallazgo: púlsala para verlo dibujado. **Ver en el mapa**, en la ficha
de un documento, parte de ese documento.

En el mapa, pulsa una persona o un lugar para ponerlo en el centro y ver lo que lo
rodea, y un documento para abrirlo; el **◎** de la esquina de un documento pone ese en
el centro. Con Atrás vuelves. Pasa el ratón por una caja o una línea para saber más.

Arrastra el fondo para mover el mapa, o una caja para cambiarla de sitio. **La
rueda**, un pellizco o los botones de la esquina acercan y alejan; el porcentaje vuelve
a colocarlo todo. En el mapa de
una persona, quien no tiene parentesco cercano con ella destaca en color.

La línea continua es lo que enlazaste tú; la discontinua, lo deducido, y la de puntos,
lo dudoso. Bajo el mapa, **Por comprobar** enseña en qué se apoya cada deducción: di
con qué papel aparece y enlázalo, o descártalo. El papel viene ya elegido cuando es el
que pondría **Personas**; cámbialo si es otro. En Gramps no se escribe nada.

En el dibujo no cabe todo: en el mapa de una persona, por ejemplo, entran 14 documentos,
primero los que enlazaste tú y los más seguros. Debajo, **No se dibujan** dice cuántos
documentos, personas y lugares quedan fuera y, al desplegarlo, cuáles son. **Por
comprobar** sí los tiene todos, se dibujen o no. **Dibujar todos** los pone en el mapa,
que entonces se recorre arrastrando; **Dibujar menos** vuelve al resumen.

En un móvil en vertical el dibujo no cabe, y el mismo mapa sale como lista: lo que está
junto al centro y, debajo de cada cosa, lo que hay más allá. Los nombres van subrayados
como se dibujaría su línea: continua, discontinua o de puntos. Gira el móvil para ver el
dibujo, o pulsa **Ver el dibujo**: se abre alrededor del centro, y arrastras para ver el
resto. **Ver la lista** vuelve.

**¿Qué une a … con…?**, bajo el mapa de una persona, busca la cadena de documentos más
corta entre ella y otra: alguien que sale en el primero y en el segundo, y así hasta
llegar. Enseña hasta tres caminos, cada uno por documentos distintos.

Un nombre solo se propone si algo lo respalda: es un nombre completo que nadie más
lleva en el árbol y las fechas lo permiten, o se nombra al lado a un pariente cercano.
Uno más corto de lo habitual en tu árbol, como «Juan García», puede ser de cualquiera
y se deja fuera. Entre varios homónimos
no se propone a nadie. Un documento que nombra a más de 12 personas se muestra, pero no
conecta a nadie: estar juntos en un árbol o en un padrón no demuestra nada.

---

## Duplicados

Pestaña **Duplicados**. Encuentra ficheros con **contenido idéntico**, aunque
se llamen distinto y estén en carpetas diferentes.

Útil cuando has descargado el mismo documento dos veces con meses de
diferencia. Regesta no borra nada: solo te los enseña.

Solo encuentra ficheros iguales byte a byte. Dos fotos de la misma página con
distinto encuadre no se detectan.

---

## Lugares y procedencias

Pestaña **Lugares**. Sirve para poner en orden los nombres que se van acumulando
al describir. Tiene dos listas, que funcionan igual.

- **Editar** corrige un nombre en todos los sitios donde esté escrito, y completa
  lo que se sabe de él: el municipio y la provincia de un lugar, o el archivo y
  la fecha de una procedencia.
- **Fundir**: marca dos o más, elige con qué nombre se quedan y pulsa **Fundir**.
  No se puede deshacer. Se conserva lo que se sabía de cada uno y también cómo
  estaba escrito: si vuelves a escribir la grafía antigua en una partida, te
  lleva al mismo lugar.
- **Borrar** quita lo que ya no hace falta. Un lugar solo se puede borrar si nada
  lo menciona; al borrar una procedencia, sus documentos se quedan sin ella.

Encima de los lugares, *nombres que pueden estar escritos de varias formas* junta
los que suenan parecido, como `Ues` e `Ybi`. Pulsa una pareja para marcarla.

### Por vincular

La tercera pestaña propone un lugar para los documentos que aún no tienen
ninguno. Lo saca del nombre de su carpeta y del de su fichero, comparándolos con
los lugares que ya conoces: los de esta lista, los que has escrito en las fichas
y, si [Gramps](#gramps) está conectado, los de tu árbol (salen marcados *en tu
árbol*).

Con Gramps conectado mira además tu árbol. Si el fichero nombra un acto que el
árbol tiene, con las mismas personas, el mismo tipo y el mismo año
(`BAUTISMO ANA GIL ROCA 1802` y el bautismo de Ana Gil Roca en 1802), propone el
lugar en que el árbol dice que fue. Así se sitúan también los certificados que
guardas todos juntos en una carpeta sin nombre de lugar.

Cada propuesta lleva su grado de certeza y el porqué:

- **Seguro**: la carpeta o el fichero se llaman así (`Pueblos/VALVERDE`), el
  lugar va tras una palabra como *parroquia de* o *registro civil de*, tu árbol
  tiene el acto con su lugar, o coinciden dos de estas fuentes.
- **Probable**: se nombra entre otras palabras, o es el tema de un título.
- **Dudoso**: puede ser un apellido (`BAUTISMO ANA VALVERDE`), el lugar de un
  archivo (`ARCHIVO DIOCESANO DE VALVERDE`), una provincia o comarca, en tu
  árbol hay varias personas con ese nombre bautizadas, casadas o enterradas en
  lugares distintos, o se nombra más de un lugar.

Las propuestas de carpeta van juntas: **Carpetas** decide de una vez todos los
documentos de una carpeta. Lo que sitúa el árbol se agrupa por carpeta y lugar:
los bautismos de una carpeta de certificados que el árbol pone en Valverde son
una sola decisión. Lo que el fichero contradice, o lo que solo dice el fichero,
va aparte en **Uno a uno**, con **Ver** para abrir el documento.

- **Vincular** escribe el lugar en los documentos y lo añade a la lista de
  lugares, enlazado con el árbol si viene de él.
- **No es este lugar** deja de proponerlo para esos documentos.
- **Vincular los N seguros** acepta de golpe todo lo seguro.
- **Deshacer la tanda** quita lo último que vinculaste de una vez, salvo en los
  documentos en que hayas cambiado el lugar después.

Solo se escribe el lugar en documentos que no tenían ninguno: lo que ya habías
puesto no se toca nunca. Con **Mostrar** ves solo un grado de certeza.

---

## Gramps

Regesta **lee** tu árbol para mostrar contexto junto a cada documento. Nunca
escribe en él.

### Conectarlo

En *Ajustes → Árbol de Gramps*, indica la ruta de tu `sqlite.db`. Suele estar en
`%APPDATA%\gramps\grampsdb\<árbol>\sqlite.db` en Windows, o en
`~/.gramps/grampsdb/<árbol>/sqlite.db` en Linux. Si usas Docker, monta su
carpeta en `/gramps` y escribe `/gramps/sqlite.db`.

Como no hay cuentas de usuario, desde aquí no se puede leer cualquier carpeta del servidor: solo las
habituales de Gramps, `/gramps`, la del árbol ya conectado y las de tus documentos. Si el tuyo
está en otro sitio, pon su carpeta en `REGESTA_GRAMPS_ROOTS` y reinicia.

Regesta copia ese fichero y consulta la copia, así que **puedes tener Gramps
abierto a la vez**. El botón *Actualizar la copia* la refresca cuando cambies algo
en el árbol. La copia nueva se comprueba antes de sustituir a la que se está usando:
si no es un árbol legible, te avisa y se queda la anterior. Al actualizarla se recogen
también los nombres que hayas corregido en Gramps: los documentos de esas personas se
encuentran entonces por el nombre nuevo.

### Enlazar un documento con una persona

En la ficha, en **Personas**: escribe un nombre y elige. Los
resultados muestran los años (`1871–1952`) para distinguir homónimos, que en una
familia son la norma.

Una vez enlazado verás:

- Sus **eventos** con fecha y lugar, también los matrimonios, que Gramps guarda
  en la familia
- **Quién más participa** en cada uno, con su papel
- Las **notas** que escribiste en Gramps
- Las **citas** ya registradas
- **Todos los documentos** que has enlazado a esa persona — pulsa para saltar

Las palabras se pueden escribir en cualquier orden, y el nexo entre los dos
apellidos (`y`, `i`, `e`) se puede omitir: «Roque Urrutia Salcedo» encuentra a «Roque
Urrutia i Salcedo». Para elegir entre homónimos, pasa el ratón por un resultado o baja
hasta él con las flechas: una tarjeta muestra sus fechas y lugares principales,
sus padres y sus cónyuges.

Un documento puede tener **varias personas** (los dos cónyuges, los herederos de
un testamento, una casa entera en un padrón): pulsa **Editar** y añádelas una a
una. Cada una se quita por separado.

El enlace se guarda en Regesta, nunca en Gramps. Estos enlaces no llevan papel:
para indicar quién es el padre y quién un testigo, marca la partida sobre la
imagen y añade ahí a las personas.

### Enlazar muchos de una vez

La pestaña **Personas** propone a quién del árbol corresponde el nombre de cada
ficha que hayas revisado, y usa la fecha para distinguir homónimos. Cuando no
cabe duda —un nombre único y una fecha que coincide—, se pueden enlazar todos de
golpe. Te deja confirmar a ti los casos en que lo que fecha el árbol es otro tipo
de hecho (una defunción, para un bautismo) o en que hay homónimos sin fechas. Lo que
confirmas se guarda como seguro, por dudosa que fuera la propuesta: lo has
comprobado tú.

De cada candidato se ven su identificador, las fechas y lugares de nacimiento,
bautismo, matrimonio y defunción que tenga el árbol, sus padres y su cónyuge.

Si estás seguro de que no es esa persona, pulsa **No es esta persona** (o **No es
ninguna**, tecla `N`): no se le vuelve a proponer para ese documento. El documento
reaparece si más adelante hay en el árbol otra persona que pueda ser. **Ahora no**,
en cambio, solo lo salta. Con `←` deshaces lo último mientras sigas en esa
pantalla.

### Ver quién está ya enlazado

En **Personas**, la vista **Enlazadas** lista a todas las personas unidas a algún
documento, desde la ficha o desde una partida. Pulsa el número de documentos para
verlos.

### Corregir y fundir personas

En **Enlazadas** se ponen también en orden los nombres de quienes solo están en
Regesta, marcados como *Local*:

- **Editar** corrige el nombre en todos los documentos a la vez. Si ya hay alguien
  anotado con ese nombre, o con una grafía que Regesta da por igual, te propone fundir
  a los dos.
- **Fundir**: marca dos o más, elige quién se queda y pulsa **Fundir**. Quien se queda
  recibe los documentos y las partidas de todos, con sus papeles y sus notas, y
  conserva los otros nombres como grafías. Si dos tenían el mismo papel en la misma
  partida, queda el enlace más seguro.
- **Al final sí está en el árbol**: pulsa **Editar**, búscalo en *Quién es en el árbol*
  y elígelo. Sus documentos pasan a ser los de esa persona de Gramps.
- **Borrar** quita a quien ya no tiene ningún documento enlazado.

Fundir no se puede deshacer. Si vuelves a escribir el nombre antiguo se anota a otra
persona: puede haber dos con el mismo nombre, y Regesta no las da por la misma.

El nombre de quien está en el árbol se corrige en Gramps, y a dos personas del árbol
solo se las puede fundir allí: Regesta nunca escribe en tu árbol.

---

## Añadir documentos nuevos

**No tienes que hacer nada.** Copia el fichero a la carpeta del NAS y en unos
segundos aparece en la aplicación, con su miniatura y su texto ya buscable.

Regesta vigila la carpeta y además la repasa entera al arrancar y cada 6 horas.

Puedes **renombrar los ficheros y cambiarlos de carpeta** con libertad: Regesta los
reconoce por su contenido y conserva todo lo que hayas escrito. También si vuelves a
numerar las páginas o intercambias dos nombres: cada descripción sigue a su imagen. Si
sustituyes un fichero por otro que ya estaba en el archivo, la descripción del que
desaparece se conserva, y vuelve si el fichero vuelve. Si todavía no has
revisado la ficha que se leyó del nombre, al corregir el nombre se corrige también.

El texto de los documentos se lee en segundo plano. Con un archivo grande, la
primera vez tarda: la pantalla de inicio dice cuántos quedan y, hasta que
termine, la búsqueda no encuentra todo lo que hay dentro.

Si has copiado algo desde otro equipo y no aparece, pulsa **Buscar
documentos nuevos** en la pantalla de inicio.

---

## Cambiar la carpeta indexada

En *Inicio → Carpeta indexada → Cambiar*.

El desplegable ofrece las carpetas que el contenedor tiene montadas. Para dar
acceso a una carpeta nueva hay que montarla en el `docker-compose.yml` y
reiniciar el contenedor:

```yaml
volumes:
  - /volume1/TU_ARCHIVO:/documents:ro
  - /volume1/otra-coleccion:/documents-2:ro
environment:
  # Las carpetas que se pueden elegir desde la interfaz, separadas por ':'
  REGESTA_ROOTS: "/documents:/documents-2"
```

Al cambiar, lo indexado de la carpeta anterior se marca como ausente pero **no
se borra**. Si vuelves a ella, tu descripción sigue ahí. Si las dos carpetas
tienen ficheros con el mismo nombre, cada uno conserva su propia ficha.

---

## Copias de seguridad

Todo tu trabajo está en la carpeta de datos (`data/`, o donde la hayas puesto):

- `regesta.db` — **tu catalogación entera**. Es lo importante
- `backups/` — copias automáticas de `regesta.db`, una por día
- `exportacion/` — la copia legible (ver abajo)
- `thumbnails/` — las miniaturas; se pueden regenerar
- `gramps-copy.db` — copia de tu árbol; se puede rehacer

Tus documentos originales ya están a salvo en el NAS; lo que no se puede
reconstruir es la descripción. Por eso Regesta guarda cada día una copia
completa de la base de datos en `backups/` y conserva las siete últimas. En **Ajustes** ves cuándo
se hizo la última, eliges cuántas se guardan (`0` desactiva las automáticas), haces una al
instante y las listas. Lo que elijas allí prevalece sobre `REGESTA_BACKUPS`, que solo fija el número
mientras nadie haya elegido.

Cuando una versión nueva tiene que cambiar la base de datos, Regesta la copia antes, también en
`backups/`, con el nombre `regesta-before-update-` y la fecha y la hora. De estas se guardan las tres
últimas, aparte de las diarias y aunque las tengas desactivadas. Si no puede hacer la copia,
Regesta no arranca y la base de datos se queda como estaba.

Esas copias están en el mismo disco que el original, así que **copia también la
carpeta de datos a otro sitio**. Si prefieres un solo fichero, llévate el último
de `backups/` y no `regesta.db`: con Regesta en marcha, parte de tu trabajo
reciente está en otros ficheros junto a él.

### Volver a una copia

1. Para el contenedor.
2. En la carpeta de datos, mueve a otro sitio `regesta.db`, `regesta.db-wal` y
   `regesta.db-shm`. Puede que los dos últimos no estén.
3. Copia la que quieras de `backups/` y llámala `regesta.db`.
4. Arranca el contenedor.

Para deshacer una actualización, vuelve a la copia hecha antes de ella y arranca la versión de Regesta
que tenías: la nueva la cambiaría otra vez. Lo que hiciste después de actualizar no está en esa copia.

### Copia legible

En *Inicio → Copia legible de tu catalogación → Exportar ahora*.

Vuelca todo lo que has descrito a formatos que se leen **sin Regesta**, en la
carpeta `exportacion/`:

| Fichero | Qué contiene |
|---|---|
| `documents.csv` | Un documento por fila, con toda su descripción |
| `entries.csv` | Las partidas marcadas dentro de los folios |
| `people-in-entries.csv` | Quién sale en cada partida, con su papel y su certeza |
| `places.csv` | Los lugares normalizados y sus otras grafías |
| `tags.csv` | Qué etiqueta lleva cada documento |
| `provenances.csv` | De dónde salió cada documento |
| `classification-scheme.csv` | La jerarquía de fondos, secciones y series |
| `documents/*.txt` | Una ficha de texto por documento descrito |
| `README.txt` | Explicación de todo lo anterior, en inglés |

Los CSV usan punto y coma, que es lo que espera Excel en español, así que se
abren con doble clic. Las fichas de texto llevan la transcripción completa, que
en una celda de hoja de cálculo se lee mal. El nombre de cada una termina en el número
del documento. Exportar no borra nada, así que en la carpeta pueden quedar fichas de
exportaciones anteriores, con el nombre que tenían entonces.

`people-in-entries.csv` es el que convierte el archivo en algo cruzable: una
fila por persona y partida, con el papel, la certeza, la fecha y el lugar. Con
él puedes preguntar en cualquier hoja de cálculo en cuántos bautismos fue
padrino la misma persona, o qué atribuciones dudosas te quedan por confirmar.

También puedes descargar una tabla suelta a tu equipo con los enlaces de debajo
del botón.

> **Por qué importa:** si dentro de diez años esta aplicación no arranca, tu
> trabajo de catalogación sigue siendo legible. Los documentos originales no se
> copian aquí: siguen donde siempre, en tu carpeta del NAS.

---

## Ajustes

Lo que es del archivo y no de tu pantalla, y algunas elecciones tuyas.

**El archivo.** Aquí están la carpeta indexada (solo se pueden elegir las que el administrador permitió) y la
conexión con Gramps, y debajo el idioma de los nombres de archivo. **Tu trabajo** tiene las copias de
seguridad y la copia legible. **En este navegador** tiene el orden en que se leen y se muestran las fechas
(día/mes/año, mes/día/año o año-mes-día), el estilo de cita por defecto y qué fecha da una cita como día de
consulta: la de la procedencia, o siempre hoy. Esas tres se guardan en cada navegador.

### Idioma de los nombres de archivo

El **perfil** es el vocabulario de los nombres de tus archivos: qué palabra dice
*bautismo*, qué erratas se toleran, qué letras cuentan como la misma al comparar
nombres. No es el idioma de la interfaz, que se elige arriba y es solo tuyo: un
archivo de ficheros en español se lee en español lo mire quien lo mire, y en el
idioma en que lo mire.

Al elegir otro, antes de nada se muestra lo que haría: cuántas fichas propuestas se
volverían a leer y cuántos nombres de personas y lugares se compararían de otra
manera. No cambia nada hasta que lo confirmas. Entonces:

- Las fichas propuestas que aún esperan se leen de nuevo con el vocabulario nuevo.
- Lo que aceptaste, corregiste o descartaste no se toca, y no cambia ningún
  documento ni ningún nombre.
- Se recalculan las claves con que se comparan los nombres, y con ellas el cruce
  con tu árbol de Gramps.

El perfil elegido aquí gana a la variable `REGESTA_PROFILE`, y la pantalla dice cuál
de las dos está en uso. Si usas un archivo propio mediante esa variable, sigue en
uso hasta que elijas aquí uno de los incluidos. Los perfiles marcados como
*ejemplo elaborado* no se han probado en un archivo real.

---

## Atajos de teclado

### En el visor

| Tecla | Acción |
|---|---|
| `←` `→` | Documento anterior y siguiente |
| `+` `−` | Acercar y alejar |
| `0` | Ajustar a la ventana |
| `F` | Buscar dentro del documento |
| `Intro` | Siguiente coincidencia (`Mayús+Intro`: anterior) |
| `L` | Modo lectura |
| `I` | Invertir |
| `A` | Panel de ajustes |
| `M` | Marcar una partida |
| `R` | Restaurar los ajustes |
| `Retroceso` | Volver al documento anterior |
| `Esc` | Cerrar |

### En la revisión

| Tecla | Acción |
|---|---|
| `Intro` | Aceptar |
| `C` | Corregir |
| `N` | No es un acto — después, `1`–`7` dicen qué es |
| `→` | Saltar |
| `V` | Ver el documento |

### General

| Tecla | Acción |
|---|---|
| `E` | Plegar o desplegar el explorador |
| `Tab` `Intro` | Recorrer lo que hay en pantalla, y pulsarlo |
| `←` `→` `↑` `↓` | En una lista de documentos, pasar de una tarjeta a otra |
| `X` | Marcar el documento (`Mayús+X`: todos hasta ese) |
| `←` `→` | En el explorador, cerrar y abrir una rama |

---

## Si algo va mal

**El contenedor se reinicia mientras lee el texto de los documentos** (código de
salida 137)
Se ha quedado sin memoria con un PDF muy grande. Al arrancar otra vez, Regesta se
salta ese PDF y sigue con el resto. Para leerlo también, sube `mem_limit` en
`docker-compose.yml` (por ejemplo a `4g`), vuelve a arrancar el contenedor y
ejecuta `docker exec regesta npm run index-text`.

**No aparece un documento que acabo de copiar**
Pulsa *Buscar documentos nuevos* en Inicio. Si sigue sin aparecer, es posible que los
avisos del sistema no lleguen a través de la red: añade `REGESTA_POLLING: "1"`
al `docker-compose.yml` y reinicia. Hazlo solo si la carpeta está en un recurso
de red (SMB, NFS). Si está en el mismo equipo, aunque Docker Desktop la monte
desde Windows, los avisos funcionan y esa opción solo ralentiza el indexado:
consulta al disco por cada archivo del archivo, y en uno grande, sobre un
montaje lento, compite con el propio indexador. El repaso completo que se hace
cada pocas horas recoge lo que se escape.

**El contenedor se detiene solo, con código de salida 137**
El sistema se quedó sin memoria (`docker inspect` muestra `OOMKilled: true`).
Regesta lee el texto de un archivo cargándolo entero, así que uno de varios
cientos de MB puede agotar la memoria de un contenedor pequeño. Los archivos de
más de 300 MB se omiten y aparecen como no legibles; el límite se cambia con
`REGESTA_MAX_TEXT_MB`, o dale más memoria al contenedor. Añade
`restart: unless-stopped` al `docker-compose.yml` para que arranque de nuevo
solo.

**Tras una actualización no arranca y el registro dice «Nothing has been changed»** (no se ha cambiado nada)
La versión nueva tiene que cambiar la base de datos y no ha podido copiarla antes. El
mensaje termina con el motivo: lo normal es que el disco esté lleno o que no pueda
escribir en la carpeta de datos. Arréglalo y vuelve a arrancarlo.

**Los duplicados y las fichas por revisar no paran de crecer**
Las versiones anteriores indexaban las copias de la carpeta `#snapshot` de
Synology, un juego más con cada instantánea. Actualiza o vuelve a compilar la imagen: en el
primer arranque Regesta quita esas copias y anota cuántas en el registro, y
conserva las que lleven trabajo tuyo.

**El contenedor sale como "unhealthy" y el registro se llena de `ENOSPC`**
El sistema se ha quedado sin avisos de ficheros. Regesta omite las carpetas
`#snapshot`, `@eaDir` y `#recycle` de Synology y, si aun así se agotan, deja de
vigilar y confía en el repaso periódico. Si sigues viéndolo, usas una
versión anterior: actualiza o vuelve a compilar la imagen (lo explica el README).

**La búsqueda no encuentra texto dentro de un PDF**
Puede ser un escaneo sin capa de texto: una imagen dentro de un PDF. Eso
necesitaría OCR, que no está implementado. O puede que aún no se haya leído, o
que esté dañado: la pantalla de inicio lo dice. Para volver a intentarlo con los
dañados: `docker exec regesta npm run index-text`.

**Un documento sale con un año imposible**
El año se leyó de un número del nombre del fichero que no era una fecha (una
signatura, un número de página). Sale tachado y marcado. Corrígelo con el
botón **Editar** de la ficha.

**«Esa carpeta no se puede indexar desde aquí»**
Desde la interfaz solo se pueden elegir `/documents` y las carpetas ya indexadas
antes, porque lo que se indexa lo puede leer cualquiera de tu red. Si montas
otra, ponlas todas en `REGESTA_ROOTS` (`/documents:/documents-2`) y reinicia.

**«No se puede leer un árbol de Gramps desde esa carpeta»**
Tu árbol está fuera de las carpetas permitidas de partida. Añade la suya a
`REGESTA_GRAMPS_ROOTS` y reinicia. Una vez puesta, esa es la lista completa. Un árbol
conectado antes se puede seguir actualizando.

**«Regesta does not answer to the name…»** (Regesta no responde a ese nombre)
Estás entrando por un nombre de dominio. Una web cualquiera podría usar uno suyo
para colarse en tu archivo, así que el tuyo hay que declararlo: añádelo a
`REGESTA_HOSTS` y reinicia. Las direcciones IP y los nombres locales (`nas`,
`nas.local`) no necesitan nada.

**Los actos salen como «Sin clasificar»**
El perfil del archivo no conoce tu vocabulario. Ejecuta
`npm run detect-profile -- --root "tu/carpeta"` y mira
[profiles/README.md](../profiles/README.md) (en inglés).

**El contenedor no ve mi carpeta**
Dentro solo existe lo que montes. Revisa `volumes` en `docker-compose.yml` y
reinicia.

**Gramps dice que la copia no se puede leer**
Comprueba la ruta: debe apuntar al `sqlite.db`, no a la carpeta. Y que esté
montada en el `docker-compose.yml`. Después vuelve a conectarlo desde **Ajustes**.

**He borrado algo sin querer**
Los documentos originales nunca se borran: Regesta no puede tocarlos. Si has
borrado una etiqueta o una partida, tendrás que rehacerla, o
[volver a una copia](#volver-a-una-copia).
