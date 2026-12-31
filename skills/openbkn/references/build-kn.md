# Build a knowledge network (end to end)

From a Vega catalog of tables:
```bash
openbkn bkn create-from-catalog <catalog-id> --name my-kn
#   lists tables → introspects columns → resolves one PK per table →
#   binds existing Vega resources → creates the KN → batch-creates object types.
#   Save index config with `openbkn vega resource update`, then build with
#   `openbkn vega resource build`.
```
From local CSVs: load them into the catalog's own database, then
`openbkn vega catalog discover <catalog-id>` and build from the catalog as
above. There is no CSV import command — the service it ran on is gone.

Without any table, when the records are to be kept on the platform: describe the
object types in a BKN package and run `openbkn bkn push <dir> --new-datasets`.
The platform creates a Dataset for each object type and binds it. See
[bkn.md](bkn.md) (「对象类的数据」) and the create-bkn skill.

Then verify: `bkn get <kn> --stats`, `bkn search <kn> "<q>"`. `create-from-catalog` needs a physical catalog (logical catalogs can't be discovered/written).
