"""从完整气相移除反应，生成零反应机理。"""
import argparse
from io import StringIO
import json
from pathlib import Path

import cantera as ct
from ruamel.yaml import YAML


def make_nonreactive(input_file, output_file):
    source_yaml = Path(input_file).read_text(encoding="utf-8-sig")
    yaml = YAML()
    mechanism = yaml.load(source_yaml)
    phase = mechanism["phases"][0]

    mechanism.pop("reactions", None)
    phase["reactions"] = "none"

    buffer = StringIO()
    yaml.dump(mechanism, buffer)
    output_yaml = buffer.getvalue()
    gas = ct.Solution(yaml=output_yaml)
    if gas.n_reactions != 0:
        raise ValueError(f"生成的零反应机理仍含 {gas.n_reactions} 条反应。")

    output = Path(output_file)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(output_yaml, encoding="utf-8")
    return {"output_file": str(output), "species_count": gas.n_species, "reaction_count": gas.n_reactions}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", dest="input_file", required=True)
    parser.add_argument("--output", dest="output_file", required=True)
    result = make_nonreactive(**vars(parser.parse_args()))
    print(json.dumps(result))
